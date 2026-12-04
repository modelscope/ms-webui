// Copyright (c) ModelScope Contributors. All rights reserved.

import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Package } from 'lucide-react';
import { toast } from 'sonner';
import { ConfigFormShell } from '@/components/ConfigFormShell';
import { EMPTY_GPU_SELECTION, GpuPicker, type GpuSelection } from '@/components/GpuPicker';
import { SearchSelect, TagInput, type SearchOption } from '@/components/SearchSelect';
import type { ConfigField } from '@/components/PageAssistant';
import { Field, FieldStack, SelectInput } from '@/components/FormField';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useSettings } from '@/settings/SettingsContext';
import { MODULES } from '@/theme/modules';
import { listCatalog, modelOption, listCkptCatalog, ckptOption, ckptPick, type CatalogEntry, type CkptEntry } from '@/api/catalog';
import { listPlugins } from '@/api/plugins';
import { listExports, startExport, type ExportTaskInfo } from '@/api/export';
import { pushRecent } from '@/store/recent';
import { prefillIntro, usePrefill } from '@/store/prefill';
import { useT } from '@/i18n';

type QuantMethod = 'none' | 'awq' | 'gptq' | 'bnb';

/** Bit width follows the method: awq / gptq are int4, bnb is int8 - no separate option */
function quantBits(method: Exclude<QuantMethod, 'none'>): number {
  return method === 'bnb' ? 8 : 4;
}

/** New export. The form posts straight to the vite task runner (POST /api/export): one task = one `swift export` child process; LoRA merge / quantize / push to Hub can be combined (the CLI supports chaining: merge, then quantize, then push). Artifacts always land in ~/.trainbench/export/<task id>/output/. The source is a single model input: a hub model or a training checkpoint - when a local ckpt matches, it is resolved automatically (full is used directly; LoRA gets its training base from lineage.json and the checkpoint path goes into adapters), same style as the deploy page's model input. */
export function ExportNewPage() {
  const { t } = useT();
  const { mode } = useSettings();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const prefill = usePrefill('export');
  const [model, setModel] = useState('');
  const [adapters, setAdapters] = useState('');
  const [mergeLora, setMergeLora] = useState(true);
  const [quant, setQuant] = useState<QuantMethod>('none');
  const [calibDataset, setCalibDataset] = useState('');
  const [push, setPush] = useState(false);
  const [hubModelId, setHubModelId] = useState('');
  const [gpuSel, setGpuSel] = useState<GpuSelection>(EMPTY_GPU_SELECTION);
  const [plugins, setPlugins] = useState<string[]>([]);
  const [extraArgs, setExtraArgs] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [modelOptions, setModelOptions] = useState<SearchOption[]>([]);
  /* Local training ckpts: path -> entry (selecting one also fills model/adapters) */
  const [ckptMap, setCkptMap] = useState<Record<string, CkptEntry>>({});
  /* Display name of the selected ckpt ('base: checkpoint', same fix as the deploy page): model holds the base name, so the echoed value cannot tell which checkpoint was chosen - override via SearchSelect's display */
  const [pickedCkpt, setPickedCkpt] = useState('');
  const [pluginOptions, setPluginOptions] = useState<SearchOption[]>([]);

  const quantOn = quant !== 'none';
  /* Merge only applies when an adapter is actually attached (written when a LoRA ckpt is selected); the switch is auto-disabled for full models */
  const merging = mergeLora && Boolean(adapters.trim());

  /* Model picker (shared by the form and the command preview): single model input - when a local training ckpt matches, it is resolved transparently: a full checkpoint fills model with its path; a LoRA checkpoint gets its training base from lineage.json (model) and the checkpoint path goes into adapters (no input box, shown only in the command preview). Changing model afterwards does not clear adapters. */
  const pickModel = (v: string) => {
    const hit = ckptPick(ckptMap, v);
    if (hit) {
      setModel(hit.model);
      setPickedCkpt(ckptOption(ckptMap[v]).label ?? '');
      if (hit.adapters) setAdapters(hit.adapters);
      return;
    }
    setPickedCkpt('');
    setModel(v);
  };

  useEffect(() => {
    /* Model candidates are assembled in one pass: the registry list (python probe, seconds) and local ckpts (live scan, milliseconds) would overwrite each other if each set on arrival; both are concatenated once complete, ckpts first - the empty-keyword dropdown truncates to the first 50, where ckpts would never show up behind 1000+ registry entries. */
    void Promise.all([
      listCatalog().then((c) => c.models).catch(() => [] as CatalogEntry[]),
      listCkptCatalog(),
    ]).then(([models, ckpts]) => {
      setModelOptions([...ckpts.map(ckptOption), ...models.map(modelOption)]);
      setCkptMap(Object.fromEntries(ckpts.map((c) => [c.path, c])));
    });
    listPlugins()
      .then((ps) => setPluginOptions(ps.map((p) => ({ value: p.source, label: p.id, hint: p.note }))))
      .catch(() => {
        /* Same as above */
      });
  }, []);

  /* 'New from template' entry: ?from=<task id> prefills the export's source and operation combo. If the task no longer exists (in-memory table cleared by a TrainBench restart) it silently falls back to a plain new export. */
  useEffect(() => {
    const from = searchParams.get('from');
    /* AI prefill and template clone are mutually exclusive entries: with a prefill, the template task is not backfilled */
    if (!from || prefill) return;
    listExports()
      .then((tasks) => {
        const src = tasks.find((x) => x.id === from);
        if (!src) return;
        setModel(src.model);
        setAdapters(src.adapters ?? '');
        setMergeLora(src.mergeLora);
        setQuant(src.quantMethod ?? 'none');
        setCalibDataset(src.calibDataset ?? '');
        setPush(src.pushToHub);
        setHubModelId(src.hubModelId ?? '');
        setPlugins(src.plugins ?? []);
        setExtraArgs(src.extraArgs ?? '');
        setGpuSel(src.gpus?.length ? { ...EMPTY_GPU_SELECTION, mode: 'local', cards: src.gpus } : EMPTY_GPU_SELECTION);
      })
      .catch(() => {
        /* Backend unreachable: keep the form empty */
      });
  }, [searchParams]);

  /* Prefill from the home-page AI create tool: read on mount (reading clears it), missing fields silently ignored. The quant field accepts only none/awq/gptq/bnb; other values are dropped and the page default applies. */
  useEffect(() => {
    if (!prefill) return;
    const f = prefill.fields;
    if (typeof f.model === 'string' && f.model.trim()) setModel(f.model.trim());
    if (typeof f.adapters === 'string') setAdapters(f.adapters.trim());
    if (typeof f.mergeLora === 'boolean') setMergeLora(f.mergeLora);
    if (f.quant === 'awq' || f.quant === 'gptq' || f.quant === 'bnb') setQuant(f.quant);
    if (typeof f.calibDataset === 'string' && f.calibDataset.trim()) setCalibDataset(f.calibDataset.trim());
    if (typeof f.push === 'boolean') setPush(f.push);
    if (typeof f.hubModelId === 'string' && f.hubModelId.trim()) setHubModelId(f.hubModelId.trim());
    if (Array.isArray(f.plugins)) setPlugins(f.plugins.map(String).filter(Boolean));
    if (Array.isArray(f.gpus) && f.gpus.length) {
      setGpuSel({
        ...EMPTY_GPU_SELECTION,
        mode: 'local',
        cards: f.gpus.map(Number).filter((n) => Number.isInteger(n) && n >= 0),
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const preview = useMemo(() => {
    const lines = [
      t('tn.cmdComment'),
      ...(gpuSel.mode === 'local' && gpuSel.cards.length
        ? [`CUDA_VISIBLE_DEVICES=${gpuSel.cards.join(',')} \\`]
        : []),
      'USE_SWIFT_V5=1 swift export \\',
      `    --model ${model || t('exp.cmdModel')}`,
      ...(merging ? [`    --adapters ${adapters || t('exp.cmdAdapters')} \\`, '    --merge_lora true \\'] : []),
      ...(quantOn
        ? [
            `    --quant_method ${quant} --quant_bits ${quantBits(quant)} \\`,
            ...(quant === 'awq' || quant === 'gptq'
              ? [`    --dataset ${calibDataset || t('exp.cmdCalib')} \\`]
              : []),
          ]
        : []),
      ...(push ? [`    --push_to_hub true --hub_model_id ${hubModelId || '<org/model>'} \\`] : []),
      ...(plugins.length ? [`    --external_plugins ${plugins.join(' ')} \\`] : []),
      ...(extraArgs.trim() ? [`    ${extraArgs.trim()} \\`] : []),
      t('exp.cmdOutput'),
    ];
    return lines.join('\n');
  }, [model, adapters, mergeLora, merging, quant, calibDataset, push, hubModelId, quantOn, gpuSel, plugins, extraArgs, t]);

  const validate = (): string | null => {
    if (!model.trim()) return t('exp.errModel');
    if (!merging && !quantOn && !push) return t('exp.errNoOp');
    if ((quant === 'awq' || quant === 'gptq') && !calibDataset.trim()) return t('exp.errCalib', { quant });
    if (push && !hubModelId.trim()) return t('exp.errHub');
    return null;
  };

  const submit = async () => {
    const error = validate();
    if (error) {
      toast.error(error);
      return;
    }
    setSubmitting(true);
    try {
      const id = await startExport({
        model: model.trim(),
        ...(merging ? { adapters: adapters.trim() } : {}),
        mergeLora: merging,
        ...(quantOn ? { quantMethod: quant } : {}),
        ...((quant === 'awq' || quant === 'gptq') && calibDataset.trim()
          ? { calibDataset: calibDataset.trim() }
          : {}),
        pushToHub: push,
        ...(push ? { hubModelId: hubModelId.trim() } : {}),
        ...(plugins.length ? { plugins } : {}),
        ...(extraArgs.trim() ? { extraArgs: extraArgs.trim() } : {}),
        ...(gpuSel.mode === 'local' && gpuSel.cards.length ? { gpus: gpuSel.cards } : {}),
      });
      pushRecent({
        id: `export:${id}`,
        label: t('exp.taskLabel', { name: adapters.trim() || model.trim().split('/').pop() || model.trim() }),
        path: `/export/${id}/artifact`,
      });
      toast.success(t('exp.started'));
      navigate('/export');
    } catch (e) {
      toast.error(String(e));
    } finally {
      setSubmitting(false);
    }
  };

  /* Fields exposed to the AI assistant (single-model semantics: the adapter is derived from the ckpt and not exposed separately) */
  const fields: ConfigField[] = [
    { key: 'model', label: t('exp.baseModel'), value: model, apply: pickModel },
    { key: 'merge_lora', label: t('exp.mergeLora'), value: merging ? 'on' : 'off', apply: (v) => setMergeLora(v === 'on') },
    { key: 'quant_method', label: t('exp.quantMethod'), value: quant, apply: (v) => setQuant(v as QuantMethod) },
    {
      key: 'push_to_hub',
      label: t('exp.pushHub'),
      value: push ? 'on' : 'off',
      apply: (v) => setPush(v === 'on'),
    },
    {
      key: 'gpu',
      label: 'GPU',
      value: gpuSel.mode === 'local' ? gpuSel.cards.join(',') : '',
      apply: () => {},
    },
  ];

  return (
    <ConfigFormShell
      module={MODULES.export}
      title={t('exp.newExport')}
      desc={t('exp.desc')}
      preview={preview}
      fields={fields}
      onSubmit={() => void submit()}
      extraArgs={extraArgs}
      onExtraArgsChange={setExtraArgs}
      warning={t('exp.warn')}
      actions={
        /* Create is disabled in expo mode: merging/quantizing is heavy work on the runtime machine and the server already returns 403 for it (expo guard in vite.config.ts). The entry stays, with a hover explanation. TooltipTrigger wraps a span because disabled buttons do not emit hover events. */
        mode === 'expo' ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex cursor-not-allowed">
                <Button onClick={() => void submit()} disabled>
                  <Package /> {t('exp.launchBtn')}
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>{t('exp.expoDisabled')}</TooltipContent>
          </Tooltip>
        ) : (
          <Button onClick={() => void submit()} disabled={submitting}>
            <Package /> {submitting ? t('tn.launching') : t('exp.launchBtn')}
          </Button>
        )
      }
      sections={[
        {
          title: t('exp.secSource'),
          content: (
            <FieldStack>
              <Field label={t('exp.baseModel')} hint={t('exp.modelHint')}>
                <SearchSelect
                  value={model}
                  onChange={pickModel}
                  options={modelOptions}
                  placeholder="Qwen/Qwen2.5-0.5B-Instruct"
                  display={pickedCkpt || undefined}
                  /* Registry has 1000+ entries: no full list on empty input; search results appear after typing (same as the train page) */
                  searchOnly
                />
              </Field>
              <Field
                label={t('tn.pluginsLabel')}
                hint={t('tn.pluginsHint')}
              >
                <TagInput
                  values={plugins}
                  onChange={setPlugins}
                  options={pluginOptions}
                  placeholder="/path/to/plugin.py"
                />
              </Field>
            </FieldStack>
          ),
        },
        {
          title: t('exp.secOps'),
          content: (
            <FieldStack>
              <Field label={t('exp.mergeLabel')} hint={t('exp.mergeHint')}>
                {/* Disabled without an adapter (full model): checked shows the effective value, same as the deploy page */}
                <Switch checked={merging} onCheckedChange={setMergeLora} disabled={!adapters.trim()} />
              </Field>
              <Field label={t('exp.quantMethod')} hint={t('exp.quantHint')}>
                <SelectInput
                  value={quant}
                  onChange={(v) => setQuant(v as QuantMethod)}
                  options={[
                    { value: 'none', label: t('exp.optNone') },
                    { value: 'awq', label: 'AWQ (int4)' },
                    { value: 'gptq', label: 'GPTQ (int4)' },
                    { value: 'bnb', label: 'BitsAndBytes (int8)' },
                  ]}
                />
              </Field>
              {quantOn && (quant === 'awq' || quant === 'gptq') && (
                <Field label={t('exp.calibLabel')} hint={t('exp.calibHint', { quant })}>
                  <Input
                    value={calibDataset}
                    onChange={(e) => setCalibDataset(e.target.value)}
                    placeholder="AI-ModelScope/alpaca-gpt4-data-zh"
                    className="h-8 text-[13px]"
                  />
                </Field>
              )}
            </FieldStack>
          ),
        },
        {
          title: t('tn.secGpu'),
          hint: t('exp.gpuHint'),
          content: (
            <FieldStack>
              <GpuPicker value={gpuSel} onChange={setGpuSel} />
            </FieldStack>
          ),
        },
        {
          title: t('exp.secHub'),
          content: (
            <FieldStack>
              <Field label={t('exp.pushLabel')}>
                <Switch checked={push} onCheckedChange={setPush} />
              </Field>
              {push && (
                <Field label="hub_model_id" hint={t('exp.hubIdHint')}>
                  <Input
                    value={hubModelId}
                    onChange={(e) => setHubModelId(e.target.value)}
                    placeholder="my-org/my-model"
                    className="h-8 text-[13px]"
                  />
                </Field>
              )}
            </FieldStack>
          ),
        },
      ]}
      assistantAutoOpen={Boolean(prefill?.context)}
      assistantIntro={prefill?.context ? prefillIntro('export', prefill) : undefined}
      assistantConv={prefill?.context?.conv}
      assistantModel={prefill?.context?.model}
    />
  );
}
