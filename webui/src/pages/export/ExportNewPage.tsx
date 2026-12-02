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

/** 位宽跟着方法走：awq / gptq 是 int4，bnb 是 int8——不单独给一个选项 */
function quantBits(method: Exclude<QuantMethod, 'none'>): number {
  return method === 'bnb' ? 8 : 4;
}

/**
 * 新建导出。表单直连 vite 任务执行器（POST /api/export）：一个任务 = 一次
 * `swift export` 子进程，LoRA 合并 / 量化 / 推送 Hub 可组合（CLI 支持链式：
 * 先合并再量化再推送）。产物固定落 ~/.trainbench/export/<任务 id>/output/。
 *
 * 源是单模型输入：hub 模型或训练产物 checkpoint——命中本机 ckpt 时自动分流
 * （full 直接用；LoRA 经 lineage.json 自动配出训练底座，断点路径写进
 * adapters），与部署页的模型输入同风格。
 */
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
  /* 本机训练 ckpt：path -> 条目（选中时联动填 model/adapters） */
  const [ckptMap, setCkptMap] = useState<Record<string, CkptEntry>>({});
  /* 选中 ckpt 的回显名（「底座:断点名」，与部署页同病同修）：model 字段落到
   * 的是底座名，回显 value 分不出选的是哪个断点——SearchSelect 的 display 覆盖 */
  const [pickedCkpt, setPickedCkpt] = useState('');
  const [pluginOptions, setPluginOptions] = useState<SearchOption[]>([]);

  const quantOn = quant !== 'none';
  /* 合并只在真的挂着 adapter（选中 LoRA ckpt 联动写入）时生效：全量模型时开关自动失效 */
  const merging = mergeLora && Boolean(adapters.trim());

  /*
   * 模型选中入口（表单与「将要执行」共用）：单模型输入——命中本机训练 ckpt 时
   * 自动分流，用户不感知：full 断点 model 直接填路径；LoRA 断点经 lineage.json
   * 自动配出训练底座（model）并把断点路径写进 adapters（无输入框，仅命令预览
   * 体现）。后改 model 不自动清 adapters。
   */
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
    /*
     * 模型候选一次装配：注册表清单（python 探针，秒级）与本机 ckpt（实时扫描，
     * 毫秒级）各自先行 set 会互相覆盖；两路到齐一次拼接，ckpt 排前——空关键
     * 词下拉截前 50，排在千余条注册表后面永远轮不到显示。
     */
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
        /* 同上 */
      });
  }, []);

  /*
   * 「以此为模板新建」入口：?from=<任务 id> 预填该导出的源与操作组合。
   * 任务不存在（TrainBench 重启后内存表清空）时静默退化为普通新建。
   */
  useEffect(() => {
    const from = searchParams.get('from');
    /* AI 预填与模板克隆是两个互斥入口：带了预填就不回填模板任务 */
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
        /* 后端暂不可达：保持空表单 */
      });
  }, [searchParams]);

  /*
   * 首页 AI 创建工具带来的预填：mount 时读取（读取即清），字段缺失静默忽略。
   * 量化字段（quant）只收 none/awq/gptq/bnb 四值，其余丢弃交给页面默认。
   */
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

  /* 交给 AI 助手的字段（单模型语义：adapter 经 ckpt 联动自动配，不再单独暴露） */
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
        /*
         * space(展览)模式创建置灰:导出会在运行机跑合并/量化(重负载),
         * 服务端已一律 403(vite.config.ts expo 防线);入口保留、悬停说明。
         * TooltipTrigger 包一层 span——disabled 按钮不冒泡 hover 事件。
         */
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
                  /* 注册表上千条：空输入不弹全量清单，键入后展示搜索结果（与训练页同款） */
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
                {/* 无 adapter（全量模型）时置灰：checked 显示实际生效值，与部署页同款 */}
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
      assistantIntro={prefill?.context ? prefillIntro('导出', prefill) : undefined}
      assistantConv={prefill?.context?.conv}
      assistantModel={prefill?.context?.model}
    />
  );
}
