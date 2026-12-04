// Copyright (c) ModelScope Contributors. All rights reserved.

import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { FlaskConical } from 'lucide-react';
import { toast } from 'sonner';
import { ConfigFormShell } from '@/components/ConfigFormShell';
import type { ConfigField } from '@/components/PageAssistant';
import { Field, FieldStack, NumberInput, SelectInput } from '@/components/FormField';
import { TagInput, type SearchOption } from '@/components/SearchSelect';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { MODULES } from '@/theme/modules';
import { listModels, type ModelConfig } from '@/api/models';
import { listPlugins } from '@/api/plugins';
import {
  listEvalDatasets,
  listEvals,
  startEval,
  type EvalDatasetInfo,
  type EvalItem,
} from '@/api/eval';
import { pushRecent } from '@/store/recent';
import { prefillIntro, usePrefill } from '@/store/prefill';
import { useT } from '@/i18n';

/** Sidebar summary of the selected eval sets: item count when a limit is set, otherwise full */
function itemSummary(items: EvalItem[]): string {
  return items
    .map((it) => (it.limit ? `${it.dataset}(${it.limit})` : it.dataset))
    .join(' ');
}

/* Normalize an archived task (datasetArgs shape) into form items (subsets shape). The persisted key is EvalScope's subset_list; archives written with the wrong key subsets are also accepted so nothing is lost on echo. */
function fromStoredItem(it: EvalItem): EvalItem {
  const inner = (it.datasetArgs as Record<string, { subset_list?: unknown; subsets?: unknown }> | undefined)?.[it.dataset];
  const raw = inner?.subset_list ?? inner?.subsets;
  const subs = Array.isArray(raw) ? raw.map(String) : undefined;
  return {
    dataset: it.dataset,
    ...(it.limit ? { limit: it.limit } : {}),
    ...(subs?.length ? { subsets: subs } : {}),
  };
}

/* models.json marker of local instances produced by the deploy page; the only entries eval accepts as target models */
const DEPLOYED_NOTE = 'swift 部署';

/** New eval. Evals depend on deployment: the target model can only be a local instance produced by the deploy page (models.json entries carrying the swift deploy note); the eval runs in swift eval api mode (--eval_url points at that instance's endpoint) and loads no model locally. Eval sets come from EvalScope's dataset registry (searchable); selecting one expands its description and subset checkboxes (partial selection is passed down via --eval_dataset_args), and each set can independently limit evaluation to the first N items. */
export function EvalNewPage() {
  const { t } = useT();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const prefill = usePrefill('eval');
  const [models, setModels] = useState<ModelConfig[]>([]);
  const [datasets, setDatasets] = useState<EvalDatasetInfo[]>([]);
  const [modelId, setModelId] = useState('');
  /** Filter the 290 benchmarks by search keyword */
  const [query, setQuery] = useState('');
  /** limit per selected dataset (key = dataset name; undefined = full) */
  const [items, setItems] = useState<EvalItem[]>([]);
  const [plugins, setPlugins] = useState<string[]>([]);
  const [extraArgs, setExtraArgs] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [pluginOptions, setPluginOptions] = useState<SearchOption[]>([]);

  useEffect(() => {
    listModels()
      .then((configs) => {
        setModels(configs);
        /* Default to the first deploy instance: eval only accepts deploy entries (note = swift deploy) */
        setModelId((prev) => prev || configs.find((m) => m.note === DEPLOYED_NOTE)?.id || '');
      })
      .catch((e) => toast.error(String(e)));
    listEvalDatasets()
      .then(setDatasets)
      .catch((e) => toast.error(String(e)));
    listPlugins()
      .then((ps) => setPluginOptions(ps.map((p) => ({ value: p.source, label: p.id, hint: p.note }))))
      .catch(() => {
        /* Catalog unreachable: TagInput still accepts free input */
      });
  }, []);

  /* 'New from template' entry: ?from=<task id> prefills the target model and eval sets (with per-set limit). If the task no longer exists (in-memory table cleared by a TrainBench restart) it silently falls back to a plain new eval; listModels' default selection does not override the modelId set here (its setModelId only applies when prev is empty). */
  useEffect(() => {
    const from = searchParams.get('from');
    /* AI prefill and template clone are mutually exclusive entries: with a prefill, the template task is not backfilled */
    if (!from || prefill) return;
    listEvals()
      .then((tasks) => {
        const src = tasks.find((x) => x.id === from);
        if (!src) return;
        setModelId(src.modelId);
        /* Legacy datasetArgs shape of old tasks: derive subsets for form echo */
        setItems(src.items.map((it) => ({ ...fromStoredItem(it) })));
        setPlugins(src.plugins ?? []);
        setExtraArgs(src.extraArgs ?? '');
      })
      .catch(() => {
        /* Backend unreachable: keep the form empty */
      });
  }, [searchParams]);

  /* Prefill from the home-page AI create tool: read on mount (reading clears it), missing fields silently ignored. Eval set items may carry a limit; dataset names not in the registry are accepted and validated before the page submits. */
  useEffect(() => {
    if (!prefill) return;
    const f = prefill.fields;
    if (typeof f.modelId === 'string' && f.modelId.trim()) setModelId(f.modelId.trim());
    if (Array.isArray(f.items)) {
      setItems(
        f.items
          .map((it) => {
            const d = String((it as Record<string, unknown>).dataset ?? '').trim();
            const limit = Number((it as Record<string, unknown>).limit);
            const subs = (it as Record<string, unknown>).subsets;
            return d
              ? {
                  dataset: d,
                  ...(Number.isInteger(limit) && limit > 0 ? { limit } : {}),
                  ...(Array.isArray(subs) && subs.length ? { subsets: subs.map(String) } : {}),
                }
              : null;
          })
          .filter((it): it is EvalItem => !!it),
      );
    }
    if (Array.isArray(f.plugins)) setPlugins(f.plugins.map(String).filter(Boolean));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return datasets;
    return datasets.filter(
      (d) =>
        d.name.toLowerCase().includes(q) ||
        d.prettyName.toLowerCase().includes(q) ||
        d.tags.some((x) => x.toLowerCase().includes(q)),
    );
  }, [datasets, query]);

  const toggle = (name: string) =>
    setItems((prev) =>
      prev.some((it) => it.dataset === name)
        ? prev.filter((it) => it.dataset !== name)
        : [...prev, { dataset: name }],
    );

  const setLimit = (name: string, limit: number | undefined) =>
    setItems((prev) =>
      prev.map((it) => (it.dataset === name ? { ...it, limit: limit && limit > 0 ? limit : undefined } : it)),
    );

  /* Subset selection: item.subsets unset = all selected (whole-set eval); once toggled, the selected list is stored, and returning to the full set normalizes back to unset (no datasetArgs). At least one is kept: unticking the last one is ignored. */
  const toggleSubset = (name: string, sub: string) => {
    const all = datasets.find((d) => d.name === name)?.subsets ?? [];
    setItems((prev) =>
      prev.map((it) => {
        if (it.dataset !== name) return it;
        const current = it.subsets ?? all;
        const next = current.includes(sub) ? current.filter((s) => s !== sub) : [...current, sub];
        if (!next.length) return it;
        return { ...it, subsets: next.length === all.length ? undefined : next };
      }),
    );
  };

  const selectAllSubsets = (name: string) =>
    setItems((prev) => prev.map((it) => (it.dataset === name ? { ...it, subsets: undefined } : it)));

  /* dataset_args shape for partial subset selection (EvalScope's {dataset: {subset_list: [...]}}). The key must be subset_list: BenchmarkMeta._update silently drops unknown keys, so writing subsets evaluates the full set without error. All-selected passes nothing: whole-set eval is equivalent to explicitly listing every subset. */
  const argsOf = (it: EvalItem): Record<string, unknown> | undefined => {
    const all = datasets.find((d) => d.name === it.dataset)?.subsets;
    if (it.subsets?.length && all && it.subsets.length < all.length) {
      return { [it.dataset]: { subset_list: it.subsets } };
    }
    return undefined;
  };

  /* Per-dataset argument tail shared by submit and preview (limit + subset selection) */
  const itemTail = (it: EvalItem): string => {
    const args = argsOf(it);
    return (
      (it.limit ? ` \\\n    --eval_limit ${it.limit}` : '') +
      (args ? ` \\\n    --eval_dataset_args ${JSON.stringify(args)}` : '')
    );
  };

  const model = models.find((m) => m.id === modelId);
  /* Target model candidates = local instances produced by the deploy page (eval depends on deployment; see the component header) */
  const deployedModels = models.filter((m) => m.note === DEPLOYED_NOTE);

  const preview = useMemo(() => {
    if (!model || !items.length) {
      return t('ev.cmdHintApi');
    }
    /* Plugins and extra arguments apply to every eval set */
    const tail =
      (plugins.length ? ` \\\n    --external_plugins ${plugins.join(' ')}` : '') +
      (extraArgs.trim() ? ` \\\n    ${extraArgs.trim()}` : '');
    return [
      t('ev.cmdApiNote'),
      ...items.map(
        (it) =>
          `swift eval \\` +
          `\n    --model ${model.model} \\` +
          `\n    --eval_url ${model.baseUrl} \\` +
          `\n    --eval_dataset ${it.dataset}` + itemTail(it) + tail,
      ),
    ].join('\n\n');
  }, [model, items, datasets, plugins, extraArgs, t]);

  const submit = async () => {
    if (!modelId || !model) {
      toast.error(t('ev.errModel'));
      return;
    }
    if (!items.length) {
      toast.error(t('ev.errDatasets'));
      return;
    }
    setSubmitting(true);
    try {
      const id = await startEval({
        modelId,
        /* subsets is form state; the backend only reads datasetArgs (present only for partial selection) */
        items: items.map((it) => {
          const args = argsOf(it);
          return {
            dataset: it.dataset,
            ...(it.limit ? { limit: it.limit } : {}),
            ...(args ? { datasetArgs: args } : {}),
          };
        }),
        ...(plugins.length ? { plugins } : {}),
        ...(extraArgs.trim() ? { extraArgs: extraArgs.trim() } : {}),
      });
      pushRecent({
        id: `eval:${id}`,
        label: t('ev.taskLabel', { name: modelId }),
        path: `/eval/${id}/overview`,
      });
      toast.success(t('ev.started'));
      navigate('/eval');
    } catch (e) {
      toast.error(String(e));
    } finally {
      setSubmitting(false);
    }
  };

  /* Fields exposed to the AI assistant */
  const fields: ConfigField[] = [
    {
      key: 'model',
      label: t('tn.modelLabel'),
      value: modelId,
      apply: setModelId,
    },
    {
      key: 'eval_dataset',
      label: t('ev.datasets'),
      value: itemSummary(items),
      /* AI may reference the selected sets, but additions/removals follow the user's checkboxes in the list */
      apply: (v) =>
        setItems(
          v
            .split(/[\s,]+/)
            .filter(Boolean)
            .map((token) => {
              const m = token.match(/^(.+)\((\d+)\)$/);
              return m
                ? { dataset: m[1], limit: Number(m[2]) }
                : { dataset: token };
            })
            .filter((it) => datasets.some((d) => d.name === it.dataset)),
        ),
    },
  ];

  return (
    <ConfigFormShell
      module={MODULES.eval}
      title={t('ev.newEval')}
      desc={t('ev.desc')}
      preview={preview}
      fields={fields}
      onSubmit={() => void submit()}
      extraArgs={extraArgs}
      onExtraArgsChange={setExtraArgs}
      warning={t('ev.warn')}
      actions={
        <Button onClick={() => void submit()} disabled={submitting}>
          <FlaskConical /> {submitting ? t('tn.launching') : t('ev.launchBtn')}
        </Button>
      }
      sections={[
        {
          title: t('ev.modelUnderTest'),
          /* Hint tooltip (Panel.hint renders a CircleHelp next to the title): the hard constraint that eval depends on deployment */
          hint: t('ev.deployHint'),
          content: (
            <FieldStack>
              <Field label={t('tn.modelLabel')} hint={t('ev.modelHint')}>
                {deployedModels.length ? (
                  <SelectInput
                    value={modelId}
                    onChange={setModelId}
                    options={deployedModels.map((m) => ({ value: m.id, label: m.id }))}
                  />
                ) : (
                  <div className="text-muted-foreground text-[13px]">
                    {t('ev.noModels')}
                  </div>
                )}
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
          title: t('ev.datasets'),
          content: (
            <FieldStack>
              <Field
                label={t('ev.pickLabel', { n: items.length })}
                hint={t('ev.pickHint')}
              >
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t('ev.searchPh')}
                  className="h-8 text-[13px]"
                />
              </Field>
              <div className="border-border/60 max-h-96 overflow-auto rounded-lg border">
                {filtered.map((d) => {
                  const picked = items.find((it) => it.dataset === d.name);
                  /* Subset selection only matters with multiple subsets (single nominal subsets such as default/main are not shown) */
                  const subsets = d.subsets && d.subsets.length > 1 ? d.subsets : undefined;
                  const pickedSubs = picked?.subsets ?? subsets ?? [];
                  return (
                    <div key={d.name} className="border-border/60 border-b last:border-b-0">
                      <div className="hover:bg-muted/50 flex items-center gap-3 px-3 py-2">
                        <button
                          type="button"
                          onClick={() => toggle(d.name)}
                          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                        >
                          <span
                            className={
                              picked
                                ? 'bg-primary text-primary-foreground flex size-4 flex-none items-center justify-center rounded text-[10px]'
                                : 'border-border size-4 flex-none rounded border'
                            }
                          >
                            {picked ? '✓' : ''}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="text-foreground block truncate text-[13px]">
                              {d.name}
                              {d.prettyName !== d.name && (
                                <span className="text-muted-foreground"> · {d.prettyName}</span>
                              )}
                            </span>
                            {(d.tags.length > 0 || d.metrics.length > 0) && (
                              <span className="text-muted-foreground/70 block truncate text-[11px]">
                                {[...d.tags, ...d.metrics].slice(0, 6).join(' / ')}
                              </span>
                            )}
                          </span>
                        </button>
                        {subsets && picked && (
                          <span className="text-muted-foreground flex-none text-[11px]">
                            {t('ev.subsetsPicked', { n: picked.subsets?.length ?? subsets.length, m: subsets.length })}
                          </span>
                        )}
                      </div>
                      {picked && (
                        /* Selecting expands: description + subset checkboxes + sample count */
                        <div className="bg-muted/30 space-y-2.5 border-t px-3 py-2.5">
                          {d.description && (
                            <p className="text-muted-foreground line-clamp-3 text-[12px]" title={d.description}>
                              {d.description}
                            </p>
                          )}
                          {subsets && (
                            <div>
                              <div className="mb-1.5 flex items-center justify-between">
                                <span className="text-muted-foreground text-[11px]">
                                  {t('ev.subsetsLabel', { n: subsets.length })}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => selectAllSubsets(d.name)}
                                  className="text-primary hover:underline text-[11px]"
                                >
                                  {t('ev.subsetsAll')}
                                </button>
                              </div>
                              <div className="flex max-h-32 flex-wrap gap-1.5 overflow-auto">
                                {subsets.map((s) => {
                                  const on = pickedSubs.includes(s);
                                  return (
                                    <button
                                      key={s}
                                      type="button"
                                      onClick={() => toggleSubset(d.name, s)}
                                      className={
                                        on
                                          ? 'bg-primary/10 border-primary/40 text-foreground rounded-full border px-2 py-0.5 text-[11px]'
                                          : 'border-border/70 text-muted-foreground rounded-full border px-2 py-0.5 text-[11px] opacity-60'
                                      }
                                    >
                                      {s}
                                    </button>
                                  );
                                })}
                              </div>
                              <p className="text-muted-foreground/70 mt-1 text-[11px]">
                                {t('ev.subsetsHint')}
                              </p>
                            </div>
                          )}
                          <div className="flex items-center gap-1.5">
                            <span className="text-muted-foreground text-[11px]">{t('ev.limitBefore')}</span>
                            <NumberInput
                              className="h-7 w-20 text-[13px]"
                              value={picked.limit}
                              onChange={(n) => setLimit(d.name, n)}
                              min={1}
                            />
                            <span className="text-muted-foreground text-[11px]">{t('ev.limitAfter')}</span>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
                {filtered.length === 0 && (
                  <div className="text-muted-foreground px-3 py-4 text-[13px]">{t('ev.noMatch')}</div>
                )}
              </div>
            </FieldStack>
          ),
        },
      ]}
      assistantAutoOpen={Boolean(prefill?.context)}
      assistantIntro={prefill?.context ? prefillIntro('eval', prefill) : undefined}
      assistantConv={prefill?.context?.conv}
      assistantModel={prefill?.context?.model}
    />
  );
}
