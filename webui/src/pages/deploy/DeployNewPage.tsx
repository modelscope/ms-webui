// Copyright (c) ModelScope Contributors. All rights reserved.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Info, Rocket } from 'lucide-react';
import { toast } from 'sonner';
import { ConfigFormShell } from '@/components/ConfigFormShell';
import { EMPTY_GPU_SELECTION, GpuPicker, type GpuSelection } from '@/components/GpuPicker';
import { SearchSelect, TagInput, type SearchOption } from '@/components/SearchSelect';
import type { ConfigField } from '@/components/PageAssistant';
import { Field, FieldStack, NumberInput, SegmentedControl } from '@/components/FormField';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useSettings } from '@/settings/SettingsContext';
import { MODULES } from '@/theme/modules';
import { listCatalog, modelOption, listCkptCatalog, ckptOption, ckptPick, type CatalogEntry, type CkptEntry } from '@/api/catalog';
import { listPlugins } from '@/api/plugins';
import { listDeploys, parallelFlags, startDeploy } from '@/api/deploy';
import { pushRecent } from '@/store/recent';
import { prefillIntro, usePrefill } from '@/store/prefill';
import { useT } from '@/i18n';
import { ParallelPlanner, type ParallelValue } from './ParallelPlanner';

/** New deployment: the form talks directly to the vite task runner (POST /api/deploy). Attached mode (no --detach): the task is owned by TrainBench and stopping sends SIGTERM for a graceful shutdown. Each deployment owns a port, all serving the standard /v1 path. Once ready, the endpoint is added to the model config page automatically. GPU allocation has two modes: local mode selects cards via CUDA_VISIBLE_DEVICES; declaring a card count only states the number (no specific cards: locally the driver assigns them, remotely the cluster scheduler does). The card count feeds --nproc_per_node (Ray gives the sampler N cards; tensor parallelism is derived by the engine from the visible cards). The cluster tier optionally takes a Ray cluster address (--ray_address) to join an existing cluster; empty = a dedicated in-task cluster (isolated via RAY_TMPDIR, see rayTmpDir) */
export function DeployNewPage() {
  const { t } = useT();
  const { mode } = useSettings();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const prefill = usePrefill('deploy');
  const [model, setModel] = useState('');
  /* Deployed model name (--served_model_name): if left empty on submit, the backend derives and registers it from the model path tail */
  const [servedName, setServedName] = useState('');
  /* Whether the name auto-follows the model: set to false once manually entered or prefilled non-empty, so changing the model no longer overwrites it; clearing returns to auto */
  const servedNameAuto = useRef(true);
  const [engine, setEngine] = useState('vllm');
  /* Service port defaults to 9000; set it to 0 to let the backend pick a free port (pickFreePort(8100)) */
  const [port, setPort] = useState<number | undefined>(9000);
  const [gpuSel, setGpuSel] = useState<GpuSelection>(EMPTY_GPU_SELECTION);
  const [plugins, setPlugins] = useState<string[]>([]);
  const [adapters, setAdapters] = useState<string[]>([]);
  /* Merge a single LoRA into the weights (--merge_lora): mutually exclusive with directly attached adapters; slower startup, but requests need no adapter routing */
  const [mergeLora, setMergeLora] = useState(false);
  /* Parallelism (abstract TP/PP/EP fields mapped to engine flags): omitted from the command line when TP/PP are 1 and EP is off */
  const [parallel, setParallel] = useState<ParallelValue>({ tp: 1, pp: 1, ep: false });
  const [extraArgs, setExtraArgs] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [modelOptions, setModelOptions] = useState<SearchOption[]>([]);
  /* Local training checkpoints: path -> entry (selecting one also fills model/adapters) */
  const [ckptMap, setCkptMap] = useState<Record<string, CkptEntry>>({});
  /* Display name of the selected checkpoint ('base:checkpoint'): the model field holds only the base name, so with several checkpoints on the same base the value alone cannot tell which one is selected; SearchSelect's display override text is supplied from here. Empty when no checkpoint is selected = show the value as is */
  const [pickedCkpt, setPickedCkpt] = useState('');
  const [pluginOptions, setPluginOptions] = useState<SearchOption[]>([]);

  /* Model selection entry (shared by the form and the 'will run' preview): a single model input that transparently routes local training checkpoints: a full checkpoint fills the path into model directly; a LoRA checkpoint resolves its training base into model via lineage.json and writes the checkpoint path into adapters (no input field, visible only in the command preview). Changing model afterwards does not clear adapters */
  const pickModel = (v: string) => {
    const hit = ckptPick(ckptMap, v);
    const next = hit ? hit.model : v;
    setModel(next);
    /* In auto-follow mode the deployment name is the model path tail (same formula as the backend); a manually entered name is kept */
    if (servedNameAuto.current) setServedName(next.split('/').pop() || '');
    if (hit) {
      setPickedCkpt(ckptOption(ckptMap[v]).label ?? '');
      if (hit.adapters) setAdapters([hit.adapters]);
    } else {
      setPickedCkpt('');
    }
  };

  useEffect(() => {
    /* Model candidates are assembled in one pass: setting the registry list (python probe, seconds) and the local checkpoints (live scan, milliseconds) separately would overwrite each other, so both are concatenated once both arrive, with checkpoints first: with an empty query the dropdown shows the first 50, and checkpoints placed after a thousand-plus registry entries would never be shown */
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

  /* Two parameterized entries: ?from=<deployment task id> prefills that deployment's parameters as a template ('new from this'; port stays 0 so the new task picks its own and does not contend with the template); ?model=<path> is the artifact directory brought by the export detail page's 'Deploy' action and only prefills the model field. A missing task (the in-memory table is cleared by a TrainBench restart) silently falls back to a plain new deployment */
  useEffect(() => {
    const from = searchParams.get('from');
    const presetModel = searchParams.get('model');
    /* AI prefill and URL params are mutually exclusive: with a prefill, URL presets are not applied */
    if (prefill) return;
    if (presetModel) setModel(presetModel);
    if (!from) return;
    listDeploys()
      .then((tasks) => {
        const src = tasks.find((x) => x.id === from);
        if (!src) return;
        setModel(src.model);
        setEngine(src.engine);
        if (src.servedName) {
          setServedName(src.servedName);
          servedNameAuto.current = false;
        }
        setPlugins(src.plugins ?? []);
        setAdapters(src.adapters ?? []);
        setGpuSel(
          src.gpus?.length
            ? { ...EMPTY_GPU_SELECTION, mode: 'local', cards: src.gpus }
            : src.gpuCount || src.rayAddress
              ? { ...EMPTY_GPU_SELECTION, mode: 'cluster', count: src.gpuCount, rayAddress: src.rayAddress ?? '' }
              : EMPTY_GPU_SELECTION,
        );
        setParallel({ tp: src.tp ?? 1, pp: src.pp ?? 1, ep: src.ep ?? false });
      })
      .catch(() => {
        /* Backend unreachable: keep the form empty */
      });
  }, [searchParams]);

  /* Prefill from the home-page AI create tool: read on mount (reading clears it); missing fields are silently ignored. The two card-selection forms are mutually exclusive: a card id list (local) or a card count (cluster); the id list wins */
  useEffect(() => {
    if (!prefill) return;
    const f = prefill.fields;
    if (typeof f.model === 'string' && f.model.trim()) setModel(f.model.trim());
    if (typeof f.served_name === 'string' && f.served_name.trim()) {
      setServedName(f.served_name.trim());
      servedNameAuto.current = false;
    }
    if (f.engine === 'vllm' || f.engine === 'sglang') setEngine(f.engine);
    const port = Number(f.port);
    if (Number.isInteger(port)) setPort(port);
    if (Array.isArray(f.plugins)) setPlugins(f.plugins.map(String).filter(Boolean));
    if (Array.isArray(f.adapters)) setAdapters(f.adapters.map(String).filter(Boolean));
    if (Array.isArray(f.gpus) && f.gpus.length) {
      setGpuSel({
        ...EMPTY_GPU_SELECTION,
        mode: 'local',
        cards: f.gpus.map(Number).filter((n) => Number.isInteger(n) && n >= 0),
      });
    } else if (Number.isInteger(f.gpuCount) && (f.gpuCount as number) > 0) {
      setGpuSel({ ...EMPTY_GPU_SELECTION, mode: 'cluster', count: f.gpuCount as number });
    }
    /* Ray cluster address from the AI prefill: a separate branch (can be passed together with the card count); the functional update does not overwrite the tier assembled above */
    if (typeof f.ray_address === 'string' && f.ray_address.trim()) {
      setGpuSel((prev) => ({ ...prev, rayAddress: f.ray_address as string }));
    }
    /* Parallelism from the AI prefill: only values >1/true are accepted; the functional merge does not overwrite the values assembled above */
    setParallel((prev) => ({
      tp: Number.isInteger(f.tp) && (f.tp as number) > 1 ? (f.tp as number) : prev.tp,
      pp: Number.isInteger(f.pp) && (f.pp as number) > 1 ? (f.pp as number) : prev.pp,
      ep: f.ep === true ? true : prev.ep,
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* Card count: number of selected cards in local mode, declared count in cluster mode; feeds --nproc_per_node */
  const nproc = gpuSel.mode === 'local' ? gpuSel.cards.length : (gpuSel.count ?? 0);
  /* Merging only applies when an adapter is actually attached (written when a LoRA checkpoint is selected); the switch is disabled for full models */
  const merging = mergeLora && adapters.length > 0;

  const preview = useMemo(() => {
    const pFlags = parallelFlags(engine, parallel);
    const lines = [
      t('dp.cmdComment'),
      ...(gpuSel.mode === 'local' && gpuSel.cards.length
        ? [`CUDA_VISIBLE_DEVICES=${gpuSel.cards.join(',')} \\`]
        : []),
      'swift deploy \\',
      `    --model ${model || t('dp.cmdModel')} \\`,
      `    --infer_backend ${engine} \\`,
      /* Deployment name follows the input; when empty it is derived as basename, same as the backend (the preview shows the name that will take effect) */
      `    --served_model_name ${servedName.trim() || model.trim().split('/').pop() || t('dp.cmdServedName')} \\`,
      ...(adapters.length ? [`    --adapters ${adapters.join(' ')} \\`] : []),
      /* merging is true only when an adapter is actually attached; the switch is disabled and ineffective for full models */
      ...(merging ? ['    --merge_lora true \\'] : []),
      ...(plugins.length ? [`    --external_plugins ${plugins.join(' ')} \\`] : []),
      ...(nproc > 1 ? [`    --nproc_per_node ${nproc} \\`] : []),
      ...pFlags.map((f) => `    ${f} \\`),
      /* Ray address given in the cluster tier: --ray_address joins an existing cluster (empty = dedicated in-task cluster, not shown) */
      ...(gpuSel.mode === 'cluster' && gpuSel.rayAddress.trim()
        ? [`    --ray_address ${gpuSel.rayAddress.trim()} \\`]
        : []),
      `    --port ${port || t('dp.cmdPort')}`,
      ...(extraArgs.trim() ? [`    ${extraArgs.trim()}`] : []),
    ];
    return lines.join('\n');
  }, [model, servedName, engine, port, gpuSel, nproc, plugins, adapters, merging, extraArgs, parallel, t]);

  const submit = async () => {
    if (!model.trim()) {
      toast.error(t('dp.errModel'));
      return;
    }
    setSubmitting(true);
    try {
      const id = await startDeploy({
        model: model.trim(),
        ...(servedName.trim() ? { servedName: servedName.trim() } : {}),
        engine,
        port: port || undefined,
        ...(plugins.length ? { plugins } : {}),
        ...(adapters.length ? { adapters } : {}),
        ...(merging ? { mergeLora: true } : {}),
        ...(extraArgs.trim() ? { extraArgs: extraArgs.trim() } : {}),
        /* Mutually exclusive modes: local gives a card id list, cluster gives a card count */
        ...(gpuSel.mode === 'local'
          ? gpuSel.cards.length
            ? { gpus: gpuSel.cards }
            : {}
          : gpuSel.count
            ? { gpuCount: gpuSel.count }
            : {}),
        /* Ray cluster address in the cluster tier: passed only when filled (empty = dedicated in-task cluster) */
        ...(gpuSel.mode === 'cluster' && gpuSel.rayAddress.trim()
          ? { rayAddress: gpuSel.rayAddress.trim() }
          : {}),
        /* Parallelism: passed only when TP/PP > 1 or EP is on (the server maps them to engine flags) */
        ...(parallel.tp > 1 ? { tp: parallel.tp } : {}),
        ...(parallel.pp > 1 ? { pp: parallel.pp } : {}),
        ...(parallel.ep ? { ep: true } : {}),
      });
      /* Recorded in the sidebar 'Recent' list on launch; the task id is the dedup key, so launching other deployments does not evict it */
      pushRecent({
        id: `deploy:${id}`,
        label: t('dp.taskLabel', { name: servedName.trim() || model.trim().split('/').pop() || model.trim() }),
        path: `/deploy/${id}/overview`,
      });
      toast.success(t('dp.started'));
      navigate('/deploy');
    } catch (e) {
      toast.error(String(e));
    } finally {
      setSubmitting(false);
    }
  };

  /* Fields handed to the AI assistant (single-model semantics: the adapter is configured via checkpoint linkage and not exposed separately) */
  const fields: ConfigField[] = [
    { key: 'model', label: t('dp.modelLabel'), value: model, apply: pickModel },
    {
      key: 'served_name',
      label: t('dp.servedName'),
      /* Shows the value that actually takes effect (empty = backend-derived basename), from the same source as the command preview */
      value: servedName.trim() || model.trim().split('/').pop() || '',
      apply: (v) => {
        setServedName(v.trim());
        servedNameAuto.current = !v.trim();
      },
    },
    { key: 'infer_backend', label: t('dp.engine'), value: engine, apply: setEngine },
    { key: 'merge_lora', label: t('dp.mergeLora'), value: merging ? 'true' : 'false', apply: (v) => setMergeLora(v === 'true') },
    { key: 'port', label: t('dp.port'), value: String(port ?? ''), apply: (v) => setPort(Number(v)) },
    {
      key: 'gpu',
      label: 'GPU',
      value:
        gpuSel.mode === 'local'
          ? gpuSel.cards.join(',')
          : gpuSel.count
            ? t('dp.clusterCards', { n: gpuSel.count })
            : '',
      apply: () => {},
    },
    { key: 'ray_address', label: t('gpu.rayAddress'), value: gpuSel.rayAddress, apply: (v) => setGpuSel((prev) => ({ ...prev, rayAddress: v.trim() })) },
    { key: 'tp', label: t('dp.parallelTp'), value: String(parallel.tp), apply: (v) => setParallel((prev) => ({ ...prev, tp: Math.max(1, Number(v) || 1) })) },
    { key: 'pp', label: t('dp.parallelPp'), value: String(parallel.pp), apply: (v) => setParallel((prev) => ({ ...prev, pp: Math.max(1, Number(v) || 1) })) },
    { key: 'ep', label: t('dp.parallelEp'), value: parallel.ep ? 'true' : 'false', apply: (v) => setParallel((prev) => ({ ...prev, ep: v === 'true' })) },
  ];

  return (
    <ConfigFormShell
      module={MODULES.deploy}
      title={t('dp.newDeploy')}
      desc={t('dp.desc')}
      preview={preview}
      fields={fields}
      onSubmit={() => void submit()}
      extraArgs={extraArgs}
      onExtraArgsChange={setExtraArgs}
      actions={
        /* Create is disabled in space (expo) mode: deployment would spawn a resident vLLM on the run machine and occupy GPUs; the server already returns 403 for it (expo guard in vite.config.ts). The entry is kept with a hover explanation. TooltipTrigger is wrapped in a span because disabled buttons do not emit hover events */
        mode === 'expo' ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex cursor-not-allowed">
                <Button onClick={() => void submit()} disabled>
                  <Rocket /> {t('dp.launchBtn')}
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>{t('dp.expoDisabled')}</TooltipContent>
          </Tooltip>
        ) : (
          <Button onClick={() => void submit()} disabled={submitting}>
            <Rocket /> {submitting ? t('tn.launching') : t('dp.launchBtn')}
          </Button>
        )
      }
      sections={[
        {
          title: t('dp.secServer'),
          content: (
            <FieldStack>
              <Field label={t('dp.modelLabel')} hint={t('dp.modelHint')}>
                <SearchSelect
                  value={model}
                  onChange={pickModel}
                  options={modelOptions}
                  placeholder="Qwen/Qwen3-8B"
                  display={pickedCkpt || undefined}
                  /* The registry has thousands of entries: no full list on empty input; search results are shown after typing (same as the training page) */
                  searchOnly
                />
              </Field>
              <Field label={t('dp.servedName')} hint={t('dp.servedNameHint')}>
                <Input
                  className="w-80"
                  value={servedName}
                  onChange={(e) => {
                    setServedName(e.target.value);
                    /* Clearing returns to auto-follow; after a non-empty manual entry, changing the model no longer overwrites the name */
                    servedNameAuto.current = e.target.value.trim() === '';
                  }}
                  placeholder={t('dp.servedNamePh')}
                />
              </Field>
              <Field label={t('dp.engine')}>
                <SegmentedControl
                  value={engine}
                  onChange={setEngine}
                  options={[
                    { value: 'vllm', label: 'vLLM' },
                    { value: 'sglang', label: 'SGLang' },
                  ]}
                />
              </Field>
              <Field label={t('dp.port')} hint={t('dp.portHint')}>
                <NumberInput
                  className="w-50"
                  value={port}
                  onChange={setPort}
                  min={0}
                  max={65535}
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
              <Field label={t('dp.mergeLora')} hint={t('dp.mergeLoraHint')}>
                {/* Switch with a status label (a lone Switch in a grid cell looks empty); disabled without an adapter (full model), checked shows the effective value */}
                <div className="flex h-8 items-center gap-2.5">
                  <Switch checked={merging} onCheckedChange={setMergeLora} disabled={!adapters.length} />
                  <span className="text-muted-foreground text-[12px]">{merging ? t('tn.switchOn') : t('tn.switchOff')}</span>
                </div>
              </Field>
            </FieldStack>
          ),
        },
        {
          title: t('tn.secGpu'),
          hint:
            gpuSel.mode === 'local'
              ? t('dp.gpuLocalHint')
              : t('dp.gpuClusterHint'),
          content: (
            <FieldStack>
              <GpuPicker value={gpuSel} onChange={setGpuSel} allowRayAddress />
              <ParallelPlanner
                model={model}
                engine={engine}
                onEngineChange={setEngine}
                value={parallel}
                onChange={setParallel}
                cards={gpuSel.mode === 'local' ? gpuSel.cards : []}
                nproc={nproc}
              />
            </FieldStack>
          ),
        },
        {
          title: t('dp.secNote'),
          content: (
            <div className="text-muted-foreground flex items-start gap-2 text-[13px] leading-5">
              <Info size={14} className="mt-0.5 flex-none" />
              {t('dp.note')}
            </div>
          ),
        },
      ]}
      assistantAutoOpen={Boolean(prefill?.context)}
      assistantIntro={prefill?.context ? prefillIntro('deploy', prefill) : undefined}
      assistantConv={prefill?.context?.conv}
      assistantModel={prefill?.context?.model}
    />
  );
}
