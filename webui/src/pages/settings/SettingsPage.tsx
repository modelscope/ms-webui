// Copyright (c) ModelScope Contributors. All rights reserved.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { ChevronDown, Lightbulb, Bot, Globe, KeyRound, Palette, Undo2, Plus, Pencil, Trash2, Terminal, FolderInput, SlidersHorizontal, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { PageHeader } from '@/components/PageHeader';
import { Column } from '@/components/Column';
import { NumberInput, SegmentedControl, SelectInput } from '@/components/FormField';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { TIPS } from '@/config/tips';
import { apiBase } from '@/api/base';
import { useSettings, CONTEXT_LENGTHS, type ContextLength } from '@/settings/SettingsContext';
import { LOCALES, useT } from '@/i18n';
import { clearSearchKey, getSearchConfig, saveSearchKey } from '@/api/search';
import { addDataRoot, listDataRoots, removeDataRoot } from '@/api/dataRoots';
import { newPromptId, PRESET_SYSTEM_PROMPTS, type SystemPromptsState } from '@/store/systemPrompts';
import { cn } from 'cn';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { deleteModel, listModels, saveModel, type ModelConfig } from '@/api/models';
import { useRemoteLoras } from '@/hooks/useRemoteListing';
import { remoteLoraOption } from '@/api/catalog';
import { ColorSchemeEditor } from './ColorSchemeEditor';

/** Model config form state: id is read-only when editing an existing model (id is the primary key; renaming means adding a new config) */
interface Draft extends ModelConfig {
  editing: boolean;
}

const EMPTY_DRAFT: Draft = {
  id: '',
  baseUrl: '',
  apiKey: '',
  model: '',
  note: '',
  editing: false,
};

/* Credential input that never echoes a stored value: the server returns '***' for set
   tokens. Focusing clears the mask for editing; blurring an untouched field restores it.
   Empty or masked posts keep the stored value server-side. */
function TokenInput({ value, onChange, placeholder, className }: {
  value: string; onChange: (v: string) => void; placeholder?: string; className?: string;
}) {
  const wasMasked = useRef(false);
  return (
    <Input
      type="password"
      value={value}
      placeholder={placeholder}
      spellCheck={false}
      className={className}
      onFocus={() => { wasMasked.current = value === '***'; if (wasMasked.current) onChange(''); }}
      onBlur={() => { if (wasMasked.current && value === '') onChange('***'); wasMasked.current = false; }}
      onChange={(e) => onChange(e.target.value.trim())}
    />
  );
}

/** Preferences: one row per setting with no form wrapper - the toggles are independent, and a form would only add an unneeded submit button and validation state. Changes apply immediately. */
export function SettingsPage() {
  const { settings, update, reset, tipsDismissed, mode } = useSettings();
  const { t, locale, setLocale } = useT();

  /* The sidebar MS Token entry jumps in with the #ms-token anchor: scroll to the ModelScope token group. Re-scroll on hash change. */
  const { hash } = useLocation();
  useEffect(() => {
    if (!hash) return;
    document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [hash]);

  /* Hub lock state and effective value (server /api/hub): deployments that set TRAINBENCH_HUB at startup pin hub in the environment - the settings page disables the toggle and shows the env value (settings may keep a stale value switched before the lock; env wins), and file edits bypassing the page are overridden by env anyway. */
  const [hubEnv, setHubEnv] = useState<{ hub?: 'ms' | 'hf'; locked: boolean }>({ locked: false });
  useEffect(() => {
    let alive = true;
    fetch(`${apiBase()}/api/hub`)
      .then((r) => (r.ok ? r.json() : { locked: false }))
      .then((b: { hub?: 'ms' | 'hf'; locked?: boolean }) => {
        if (alive) setHubEnv({ hub: b.hub, locked: b.locked === true });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  /* The web search key does not go through SettingsContext (localStorage): keys can only live on the runtime machine (~/.trainbench/search.json, same rule as model configs); this is merely its management UI. hasKey only says whether one is configured; the plaintext never leaves the server. */
  const [hasKey, setHasKey] = useState(false);
  const [tavilyKey, setTavilyKey] = useState('');

  /* External data directories (machine-side ~/.trainbench/data-roots.json, same rule as the search key): local directories registered for read-only exploration of raw data by agent file tools. This is merely its management UI. */
  const [dataRoots, setDataRoots] = useState<string[]>([]);
  const [rootInput, setRootInput] = useState('');

  /* Model configs (machine-side models.json, same rule as the search key): read by the chat page dropdown. Local services started by the deploy page are registered/removed there (note 'swift deploy') and not shown here - the list only shows manually registered OpenAI-compatible connections. Machine-side is read-only in expo mode (writes return 403). */
  const [models, setModels] = useState<ModelConfig[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const manualModels = models.filter((m) => m.note !== 'swift 部署');
  /* Remote LoRA checkpoints (twinkle-server): "add from LoRA list" turns one into a connection to its server's OpenAI endpoint - the base model with adapter_uri. Auth is the machine-side key, so normal mode only (expo keeps models.json read-only anyway). */
  const sessionToken = settings.msToken && settings.msToken !== '***' ? settings.msToken : '';
  const { baseUrl: loraServer, loras: remoteLoras } = useRemoteLoras(mode !== 'expo', {
    token: sessionToken,
    base: settings.serverBaseUrl,
  });
  const loraPicks = remoteLoras.flatMap((l) => l.checkpoints.map((c) => remoteLoraOption(l, c)));
  const addLoraModel = (uri: string) => {
    const run = remoteLoras.find((l) => l.checkpoints.some((c) => c.uri === uri));
    if (!run) return;
    const gateway = loraServer.replace(/\/+$/, '');
    setDraft({
      ...EMPTY_DRAFT,
      id: `${run.baseModel.split('/').pop() || run.baseModel}:${uri.split('/').pop()}`,
      baseUrl: gateway.endsWith('/api/v1') ? gateway : `${gateway}/api/v1`,
      model: run.baseModel,
      adapterUri: uri,
      note: 'twinkle LoRA',
    });
  };

  const refreshModels = useCallback(async () => {
    try {
      setModels(await listModels());
    } catch (e) {
      toast.error(String(e));
    }
  }, []);

  const submitModel = async () => {
    if (!draft) return;
    if (!draft.id.trim() || !draft.baseUrl.trim() || !draft.model.trim()) {
      toast.error(t('md.errRequired'));
      return;
    }
    try {
      await saveModel({ ...draft, id: draft.id.trim() });
      toast.success(t('common.saved', { name: draft.id.trim() }));
      setDraft(null);
      await refreshModels();
    } catch (e) {
      toast.error(String(e));
    }
  };

  /* The system prompt library lives in global settings (persisted machine-side); saved on change (debounced POST) and effective immediately - the chat page reads it on every send. */
  const sysPrompts = settings.systemPrompts;
  const persistPrompts = (next: SystemPromptsState) => update('systemPrompts', next);
  const updatePrompt = (id: string, patch: Partial<{ name: string; text: string }>) =>
    persistPrompts({
      ...sysPrompts,
      prompts: sysPrompts.prompts.map((p) => (p.id === id ? { ...p, ...patch } : p)),
    });
  const removePrompt = (id: string) => {
    if (sysPrompts.prompts.length <= 1) {
      toast.warning(t('settings.keepOnePrompt'));
      return;
    }
    const prompts = sysPrompts.prompts.filter((p) => p.id !== id);
    const fallback = prompts[0].id;
    persistPrompts({
      ...sysPrompts,
      prompts,
      baseId: sysPrompts.baseId === id ? fallback : sysPrompts.baseId,
      researchId: sysPrompts.researchId === id ? fallback : sysPrompts.researchId,
    });
  };
  const addPrompt = () =>
    persistPrompts({
      ...sysPrompts,
      prompts: [
        ...sysPrompts.prompts,
        { id: newPromptId(sysPrompts.prompts), name: t('settings.customPromptName', { n: sysPrompts.prompts.length - 1 }), text: '' },
      ],
    });

  useEffect(() => {
    getSearchConfig()
      .then((c) => setHasKey(Boolean(c.tavilyKey)))
      .catch((e) => toast.error(String(e)));
    if (mode !== 'expo') {
      listDataRoots()
        .then(setDataRoots)
        .catch((e) => toast.error(String(e)));
    }
    void refreshModels();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveKey = async () => {
    if (!tavilyKey.trim()) return;
    try {
      await saveSearchKey(tavilyKey.trim());
      setHasKey(true);
      setTavilyKey('');
      toast.success(t('settings.keySaved'));
    } catch (e) {
      toast.error(String(e));
    }
  };

  const removeKey = async () => {
    try {
      await clearSearchKey();
      setHasKey(false);
      setTavilyKey('');
      toast.success(t('settings.keyCleared'));
    } catch (e) {
      toast.error(String(e));
    }
  };

  const addRoot = async () => {
    if (!rootInput.trim()) return;
    try {
      setDataRoots(await addDataRoot(rootInput.trim()));
      setRootInput('');
      toast.success(t('settings.rootAdded'));
    } catch (e) {
      toast.error(String(e));
    }
  };

  const removeRoot = async (p: string) => {
    try {
      await removeDataRoot(p);
      setDataRoots((rs) => rs.filter((r) => r !== p));
    } catch (e) {
      toast.error(String(e));
    }
  };

  /* Expo mode login gate: the settings page holds this session's preferences (in memory) and requires login first. No gate in normal mode - single-user self-hosting, the machine-side files are the user's own. */
  return (
    <div className="pb-10">
      <PageHeader
        title={t('settings.title')}
        desc={
          mode === 'expo'
            ? t('settings.descExpo')
            : t('settings.descNormal')
        }
        extra={
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              reset();
              toast.success(t('settings.resetDone'));
            }}
          >
            <Undo2 /> {t('settings.resetDefaults')}
          </Button>
        }
      />

      <Column>
        <Group icon={<Bot size={13} />} title={t('settings.ai')} desc={t('settings.aiDesc')}>
          <Row
            label={t('settings.aiConfirm')}
            hint={t('settings.aiConfirmHint')}
          >
            <Switch
              checked={settings.aiConfirmBeforeApply}
              onCheckedChange={(v) => {
                update('aiConfirmBeforeApply', v);
                if (!v) toast.warning(t('settings.aiConfirmOffToast'));
              }}
            />
          </Row>
        </Group>

        {/* System prompt library. Each of the chat page's two modes binds one: regular chat (testing training results) and the 'Research' pill (Research assistant). Two presets, editable, extendable. */}
        <Group
          icon={<Bot size={13} />}
          title={t('settings.prompts')}
          desc={t('settings.promptsDesc')}
        >
          <Row
            label={t('settings.basePrompt')}
            hint={t('settings.basePromptHint')}
          >
            <SelectInput
              className="w-44"
              value={sysPrompts.baseId}
              onChange={(v) => persistPrompts({ ...sysPrompts, baseId: v })}
              options={sysPrompts.prompts.map((p) => ({ value: p.id, label: p.nameKey ? t(p.nameKey) : p.name }))}
            />
          </Row>
          <Row
            label={t('settings.researchPrompt')}
            hint={t('settings.researchPromptHint')}
          >
            <SelectInput
              className="w-44"
              value={sysPrompts.researchId}
              onChange={(v) => persistPrompts({ ...sysPrompts, researchId: v })}
              options={sysPrompts.prompts.map((p) => ({ value: p.id, label: p.nameKey ? t(p.nameKey) : p.name }))}
            />
          </Row>
          {sysPrompts.prompts.map((p) => (
            <div key={p.id} className="border-border/60 border-b px-0.5 py-3.5">
              <div className="flex items-center gap-2">
                <Input
                  value={p.name}
                  onChange={(e) => updatePrompt(p.id, { name: e.target.value })}
                  placeholder={t('settings.promptNamePlaceholder')}
                  className="h-8 w-44 text-[13px]"
                />
                <span className="text-muted-foreground text-[11px]">
                  {p.id === sysPrompts.baseId && t('settings.promptBaseTag')}
                  {p.id === sysPrompts.baseId && p.id === sysPrompts.researchId && ' · '}
                  {p.id === sysPrompts.researchId && t('settings.promptResearchTag')}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="ms-auto"
                  onClick={() => removePrompt(p.id)}
                >
                  <Trash2 /> {t('common.delete')}
                </Button>
              </div>
              <Textarea
                value={p.text}
                onChange={(e) => updatePrompt(p.id, { text: e.target.value })}
                placeholder={t('settings.promptTextPlaceholder')}
                spellCheck={false}
                className="mt-2 font-mono text-xs leading-5"
                rows={p.text.length > 400 ? 8 : 3}
              />
            </div>
          ))}
          <div className="border-border/60 flex items-center gap-2 border-b px-0.5 py-3.5">
            <Button size="sm" variant="outline" onClick={addPrompt}>
              <Plus /> {t('settings.addPrompt')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                persistPrompts(PRESET_SYSTEM_PROMPTS);
                toast.success(t('settings.promptsRestored'));
              }}
            >
              <Undo2 /> {t('settings.restorePrompts')}
            </Button>
          </div>
        </Group>

        {/* Web search group. The key lives on the runtime machine (same rule as model config, see the state comment above), so this group stays out of SettingsContext's localStorage and 'restore defaults' won't touch it. Hidden entirely in demo mode: the machine-side key is shared and writes are rejected by the server with 403. */}
        {mode !== 'expo' && (
          <Group icon={<Globe size={13} />} title={t('settings.search')} desc={t('settings.searchDesc')}>
          <Row
            label={t('settings.tavilyKey')}
            hint={
              hasKey
                ? t('settings.tavilyKeyHintOn')
                : t('settings.tavilyKeyHintOff')
            }
          >
            <div className="flex items-center gap-2">
              <Input
                type="password"
                value={tavilyKey}
                onChange={(e) => setTavilyKey(e.target.value)}
                placeholder={hasKey ? t('settings.tavilyPlaceholderOn') : t('settings.tavilyPlaceholderOff')}
                className="w-52"
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void saveKey();
                  }
                }}
              />
              <Button size="sm" disabled={!tavilyKey.trim()} onClick={() => void saveKey()}>
                {t('common.save')}
              </Button>
              {hasKey && (
                <Button size="sm" variant="ghost" onClick={() => void removeKey()}>
                  {t('common.clear')}
                </Button>
              )}
            </div>
          </Row>
          </Group>
        )}

        {mode !== 'expo' && (
          <Group
            icon={<FolderInput size={13} />}
            title={t('settings.dataRoots')}
            desc={t('settings.dataRootsDesc')}
          >
            <Row
              label={t('settings.addDataRoot')}
              hint={
                dataRoots.length
                  ? t('settings.dataRootHintHas')
                  : t('settings.dataRootHintEmpty')
              }
            >
              <div className="flex items-center gap-2">
                <Input
                  value={rootInput}
                  onChange={(e) => setRootInput(e.target.value)}
                  placeholder="/data/my-business"
                  spellCheck={false}
                  className="w-64"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void addRoot();
                    }
                  }}
                />
                <Button size="sm" disabled={!rootInput.trim()} onClick={() => void addRoot()}>
                  {t('settings.register')}
                </Button>
              </div>
            </Row>
            {dataRoots.map((p) => (
              <Row key={p} label={p} hint={t('settings.dataRootHint')}>
                <Button size="sm" variant="ghost" onClick={() => void removeRoot(p)}>
                  <Trash2 /> {t('settings.remove')}
                </Button>
              </Row>
            ))}
          </Group>
        )}

        {/* Runtime: the python spawned by the task executor. A setting because the interpreter first on PATH in a container may not have ray/vllm/twinkle; switching environments shouldn't require code changes. Priority: SWIFT_PYTHON env var > this value > server built-in default; read on every spawn. */}
        <Group icon={<Terminal size={13} />} title={t('settings.runtime')} desc={t('settings.runtimeDesc')}>
          {/* Hub source: model/dataset downloads for task subprocesses and skill list ownership (ModelScope default / HuggingFace). Read on spawn so it takes effect without restart; if TRAINBENCH_HUB is set at startup the display is locked: env wins, the setting only applies when there is no env. */}
          <Row
            label={t('settings.hub')}
            hint={hubEnv.locked ? t('settings.hubHintLocked') : t('settings.hubHint')}
          >
            <Switch
              checked={hubEnv.locked ? hubEnv.hub === 'hf' : settings.hub === 'hf'}
              disabled={hubEnv.locked}
              onCheckedChange={(v) => update('hub', v ? 'hf' : 'ms')}
            />
          </Row>
          <Row
            label={t('settings.python')}
            hint={
              settings.pythonPath
                ? t('settings.pythonHintSet')
                : t('settings.pythonHintEmpty')
            }
          >
            <Input
              value={settings.pythonPath ?? ''}
              onChange={(e) => update('pythonPath', e.target.value.trim() || null)}
              placeholder="/usr/local/bin/python"
              spellCheck={false}
              className="w-64"
            />
          </Row>
          {/* twinkle-server endpoint: the global default for remote training (--mode remote). Task-level server_base_url/server_api_key params take priority over this; when empty it defaults by hub (ms→modelscope.cn/twinkle, hf→modelscope.ai/twinkle). Read on every spawn, takes effect immediately. Enter the gateway root (the /api/v1 prefix is added automatically). */}
          <Row label={t('settings.serverUrl')} hint={t('settings.serverUrlHint')}>
            <Input
              value={settings.serverBaseUrl ?? ''}
              onChange={(e) => update('serverBaseUrl', e.target.value.trim() || null)}
              placeholder="http://127.0.0.1:8300"
              spellCheck={false}
              className="w-64"
            />
          </Row>
          <Row label={t('settings.serverApiKey')} hint={t('settings.serverApiKeyHint')}>
            <TokenInput
              value={settings.serverApiKey ?? ''}
              onChange={(v) => update('serverApiKey', v || null)}
              placeholder={t('settings.serverApiKeyOptional')}
              className="w-64"
            />
          </Row>
        </Group>

        {/* ModelScope access token (PAT): auth for the research chat's default model, the Tinker service and remote training. Empty falls back to the MS_TOKEN env at startup; stored values never echo back (masked GET). Demo mode keeps it in browser session memory only. */}
        <Group id="ms-token" icon={<KeyRound size={13} />} title={t('settings.msToken')}>
          <Row label={t('settings.msToken')} hint={t('settings.msTokenHint')}>
            <TokenInput
              value={settings.msToken}
              onChange={(v) => update('msToken', v)}
              placeholder="ms-…"
              className="w-64"
            />
            {/* Caught here: a browser cannot put such a value into a request header, every later request would throw */}
            {settings.msToken && !/^[\x21-\x7e]+$/.test(settings.msToken.trim()) && (
              <p className="text-destructive text-xs">{t('settings.msTokenCharset')}</p>
            )}
          </Row>
        </Group>

        {/* HuggingFace access token: credential for downloading gated/private models when hub=hf (HF_TOKEN). Independent of the MS token: that one covers the research chat/Tinker inference API, this one the download channel; when empty it falls back to the standard HF_TOKEN exported in the shell. */}
        <Group id="hf-token" icon={<KeyRound size={13} />} title={t('settings.hfToken')}>
          <Row label={t('settings.hfToken')} hint={t('settings.hfTokenHint')}>
            <TokenInput
              value={settings.hfToken}
              onChange={(v) => update('hfToken', v)}
              placeholder="hf_…"
              className="w-64"
            />
          </Row>
        </Group>

        {/* Model configs: manually registered OpenAI-compatible connections (the other half of the chat page dropdown). Local services started from the deploy page are registered/removed there and not shown here; there may be many entries, so the group is collapsible. Machine-side read-only in demo mode (writes are rejected by the server with 403). */}
        <Group
          icon={<Bot size={13} />}
          title={t('md.title')}
          desc={mode === 'expo' ? t('md.descExpo') : t('md.descNormal')}
          collapsible
          extra={t('settings.modelsCount', { n: manualModels.length })}
        >
          {mode !== 'expo' && (
            <div className="border-border/60 flex items-center border-b px-0.5 py-3.5">
              <Button size="sm" variant="outline" onClick={() => setDraft({ ...EMPTY_DRAFT })}>
                <Plus /> {t('md.add')}
              </Button>
              {loraPicks.length > 0 && (
                <SelectInput
                  value=""
                  onChange={addLoraModel}
                  options={loraPicks}
                  placeholder={t('md.addFromLora')}
                  className="h-8 w-56"
                />
              )}
            </div>
          )}
          {draft && (
            <div className="border-border/60 border-b px-0.5 py-3.5">
              <div className="border-border bg-card flex flex-col gap-4 rounded-xl border p-4">
                <div className="text-foreground text-sm font-medium">
                  {draft.editing ? t('common.editing', { id: draft.id }) : t('md.add')}
                </div>
                <div className="grid gap-4 md:grid-cols-2">
                  <Field
                    label={t('common.name')}
                    hint={t('md.nameHint')}
                    value={draft.id}
                    disabled={draft.editing}
                    onChange={(v) => setDraft({ ...draft, id: v })}
                  />
                  <Field
                    label={t('dp.servedName')}
                    hint={t('md.modelHint')}
                    value={draft.model}
                    onChange={(v) => setDraft({ ...draft, model: v })}
                  />
                  <Field
                    label="Base URL"
                    hint={t('md.baseUrlHint')}
                    value={draft.baseUrl}
                    onChange={(v) => setDraft({ ...draft, baseUrl: v })}
                  />
                  <Field
                    label="API Key"
                    hint={t('md.keyHint')}
                    value={draft.apiKey ?? ''}
                    password
                    onChange={(v) => setDraft({ ...draft, apiKey: v })}
                  />
                  <Field
                    label={t('common.note')}
                    hint={t('md.noteHint')}
                    value={draft.note ?? ''}
                    onChange={(v) => setDraft({ ...draft, note: v })}
                  />
                  <Field
                    label={t('md.adapterUri')}
                    hint={t('md.adapterUriHint')}
                    value={draft.adapterUri ?? ''}
                    onChange={(v) => setDraft({ ...draft, adapterUri: v.trim() || undefined })}
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>
                    {t('common.cancel')}
                  </Button>
                  <Button size="sm" onClick={() => void submitModel()}>
                    {t('common.save')}
                  </Button>
                </div>
              </div>
            </div>
          )}
          {manualModels.length === 0 && !draft && (
            <div className="text-muted-foreground rounded-xl border border-dashed p-8 text-center text-sm">
              {t('md.empty')}
            </div>
          )}
          {manualModels.map((m) => (
            <div key={m.id} className="border-border/60 flex items-center gap-3 border-b px-0.5 py-3.5">
              <span className="bg-primary/10 text-primary flex size-8 flex-none items-center justify-center rounded-lg">
                <Bot size={15} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-foreground flex items-baseline gap-2 truncate text-sm font-medium">
                  {m.id}
                  <span className="text-muted-foreground truncate font-normal">{m.model}</span>
                </div>
                <div className="text-muted-foreground mt-0.5 truncate text-xs">
                  {m.baseUrl}
                  {m.note ? ` · ${m.note}` : ''}
                </div>
              </div>
              {/* Machine configs are read-only in demo mode: no edit/delete (the server also returns 403 as a second guard) */}
              {mode !== 'expo' && (
                <div className="flex flex-none gap-1">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-8"
                    onClick={() => setDraft({ ...m, editing: true })}
                  >
                    <Pencil size={14} />
                  </Button>
                  {/* window.confirm is disabled by the sandbox in the preview iframe (never shows, always false), so confirmations use AlertDialog */}
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-destructive hover:text-destructive size-8"
                        aria-label={t('common.delete')}
                      >
                        <Trash2 size={14} />
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>{t('md.delTitle', { id: m.id })}</AlertDialogTitle>
                        <AlertDialogDescription>{t('md.delDesc')}</AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
                        <AlertDialogAction
                          onClick={() => {
                            void deleteModel(m.id)
                              .then(refreshModels)
                              .then(() => toast.success(t('common.deleted', { name: m.id })))
                              .catch((e) => toast.error(String(e)));
                          }}
                        >
                          {t('common.delete')}
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>
              )}
            </div>
          ))}
        </Group>

        {/* Chat params: sent with every chat request from every chat surface (home page, page assistants). The context budget drives the rolling summary and the in-turn truncation of old tool results */}
        <Group icon={<SlidersHorizontal size={13} />} title={t('settings.chatDefaults')} desc={t('settings.chatDefaultsDesc')}>
          <Row label={t('settings.temperature')} hint={t('settings.temperatureHint')}>
            <NumberInput
              value={settings.chatDefaults.temperature}
              onChange={(n) => update('chatDefaults', { ...settings.chatDefaults, temperature: n ?? 0.7 })}
            />
          </Row>
          <Row label={t('settings.topP')} hint={t('settings.topPHint')}>
            <NumberInput
              value={settings.chatDefaults.topP}
              onChange={(n) => update('chatDefaults', { ...settings.chatDefaults, topP: n ?? 0.8 })}
            />
          </Row>
          <Row label={t('settings.contextLength')} hint={t('settings.contextLengthHint')}>
            <SegmentedControl
              value={String(settings.chatDefaults.contextLength)}
              onChange={(v) =>
                update('chatDefaults', { ...settings.chatDefaults, contextLength: Number(v) as ContextLength })
              }
              options={CONTEXT_LENGTHS.map((n) => ({ value: String(n), label: `${n / 1000}K` }))}
            />
          </Row>
        </Group>

        <Group icon={<Lightbulb size={13} />} title={t('settings.tips')} desc={t('settings.tipsDesc')}>
          <Row
            label={t('settings.tipsBar')}
            hint={
              tipsDismissed && settings.tipsEnabled
                ? t('settings.tipsDismissed')
                : t('settings.tipsPool', { visible: TIPS.length })
            }
          >
            <Switch
              checked={settings.tipsEnabled}
              onCheckedChange={(v) => update('tipsEnabled', v)}
            />
          </Row>
        </Group>

        {/* Home-page examples: the three prompts under the chat input; a click fills the input with Auto Research on */}
        <Group icon={<Sparkles size={13} />} title={t('settings.heroCases')} desc={t('settings.heroCasesDesc')}>
          <Row label={t('settings.heroCasesBar')}>
            <Switch
              checked={settings.showHeroCases}
              onCheckedChange={(v) => update('showHeroCases', v)}
            />
          </Row>
        </Group>

        {/* Appearance: language and theme (same source as the sidebar/title bar switchers) */}
        <Group icon={<Palette size={13} />} title={t('settings.appearance')} desc={t('settings.appearanceDesc')}>
          <Row label={t('settings.language')} hint={t('settings.languageHint')}>
            <SelectInput
              className="w-44"
              value={locale}
              onChange={(v) => setLocale(v as typeof locale)}
              options={LOCALES.map((l) => ({ value: l.value, label: l.label }))}
            />
          </Row>
          <Row label={t('settings.theme')}>
            <SegmentedControl
              value={settings.theme}
              onChange={(v) => update('theme', v as typeof settings.theme)}
              options={[
                { value: 'light', label: t('theme.light') },
                { value: 'dark', label: t('theme.dark') },
                { value: 'system', label: t('theme.system') },
              ]}
            />
          </Row>
          <ColorSchemeEditor mode="light" />
          <ColorSchemeEditor mode="dark" />
        </Group>
      </Column>
    </div>
  );
}

/** A settings group: title + description + rows. id supports in-page anchor jumps (sidebar MS Token entry). collapsible: the title row toggles the content, keeping groups with many entries (model configs) from stretching the page; extra: a small slot right of the title row (e.g. entry count), usually paired with collapsible. */
function Group({
  icon,
  title,
  desc,
  id,
  children,
  collapsible,
  extra,
}: {
  icon?: ReactNode;
  title: string;
  desc?: string;
  id?: string;
  children: ReactNode;
  collapsible?: boolean;
  extra?: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  const head = (
    <>
      {icon && <span className="text-muted-foreground">{icon}</span>}
      <h3 className="text-foreground text-base font-semibold">{title}</h3>
      {extra && <span className="text-muted-foreground ms-auto text-xs">{extra}</span>}
    </>
  );
  return (
    <section id={id} className="mb-8 scroll-mt-4 rounded-md">
      {collapsible ? (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="mb-1.5 flex w-full cursor-pointer items-center gap-[7px] text-left"
        >
          <ChevronDown
            size={14}
            className={cn('text-muted-foreground transition-transform', !open && '-rotate-90')}
          />
          {head}
        </button>
      ) : (
        <div className="mb-1.5 flex items-center gap-[7px]">{head}</div>
      )}
      {(!collapsible || open) && (
        <>
          {desc && <div className="text-muted-foreground mb-4 text-[12.5px]">{desc}</div>}
          <div className="border-border/60 border-t">{children}</div>
        </>
      )}
    </section>
  );
}

/** One settings row: name + one-line description on the left, control on the right. The description row is deliberate: several of these toggles (especially AI confirmation) have a cost when turned off, and that cost must be stated beside them rather than explained after something goes wrong. */
function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="border-border/60 flex items-center gap-5 border-b px-0.5 py-3.5">
      <div className="min-w-0 flex-1">
        <div className="text-foreground text-[13.5px]">{label}</div>
        {hint && (
          <div className="text-muted-foreground mt-0.5 text-xs leading-[17px]">{hint}</div>
        )}
      </div>
      <div className="flex-none">{children}</div>
    </div>
  );
}

/** One form cell: label + description + input, compact vertical layout (model config form) */
function Field({
  label,
  hint,
  value,
  onChange,
  disabled,
  password,
}: {
  label: string;
  hint: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  password?: boolean;
}) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-foreground text-[13px] font-medium">{label}</span>
      <Input
        value={value}
        disabled={disabled}
        type={password ? 'password' : 'text'}
        onChange={(e) => onChange(e.target.value)}
        placeholder={hint}
        className="h-8 text-[13px]"
      />
      <span className="text-muted-foreground text-xs">{hint}</span>
    </label>
  );
}
