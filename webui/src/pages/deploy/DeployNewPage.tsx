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

/**
 * 新建部署：表单直连 vite 任务执行器（POST /api/deploy）。
 * attached 模式（无 --detach）：任务由 TrainBench 持有，停止=SIGTERM 优雅关停；
 * 多部署各占一个端口、路径都是标准 /v1。就绪后 endpoint 自动进模型配置页。
 * 显卡分配两模式：本机选卡走 CUDA_VISIBLE_DEVICES；声明卡数只声明张数
 * （不挑具体卡：本机由驱动分配，远端卡由集群调度）。卡数统一进 --nproc_per_node——
 * Ray 据此给 sampler 分 N 张卡，张量并行由引擎从可见卡自动推出。
 * 集群档可另填 Ray 集群地址（--ray_address）连接已有集群；留空 = 任务内
 * 独立集群（RAY_TMPDIR 隔离，见 rayTmpDir）。
 */
export function DeployNewPage() {
  const { t } = useT();
  const { mode } = useSettings();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const prefill = usePrefill('deploy');
  const [model, setModel] = useState('');
  /* 部署模型名（--served_model_name）：留空提交则后端按模型路径尾段推导登记 */
  const [servedName, setServedName] = useState('');
  /* 名字是否自动跟随模型：手填/预填非空后置 false，换选模型不再覆盖；清空回自动 */
  const servedNameAuto = useRef(true);
  const [engine, setEngine] = useState('vllm');
  /* 服务端口默认 9000：改成 0 则交回后端自动挑空闲端口（pickFreePort(8100)） */
  const [port, setPort] = useState<number | undefined>(9000);
  const [gpuSel, setGpuSel] = useState<GpuSelection>(EMPTY_GPU_SELECTION);
  const [plugins, setPlugins] = useState<string[]>([]);
  const [adapters, setAdapters] = useState<string[]>([]);
  /* 合并单个 LoRA 进权重（--merge_lora）：与 adapters 直挂二选一——勾了它启动慢但请求免 adapter 路由 */
  const [mergeLora, setMergeLora] = useState(false);
  /* 并行度（TP/PP/EP 抽象字段，按引擎映射旗标）：TP/PP 为 1、EP 关闭时命令行不输出 */
  const [parallel, setParallel] = useState<ParallelValue>({ tp: 1, pp: 1, ep: false });
  const [extraArgs, setExtraArgs] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [modelOptions, setModelOptions] = useState<SearchOption[]>([]);
  /* 本机训练 ckpt：path -> 条目（选中时联动填 model/adapters） */
  const [ckptMap, setCkptMap] = useState<Record<string, CkptEntry>>({});
  /*
   * 选中 ckpt 的回显名（「底座:断点名」）：model 字段落到的是底座名，多个断点
   * 同底座时回显 value 分不出选的是哪个——SearchSelect 的 display 覆盖文本
   * 由此供给；未选 ckpt 时空串 = 回显 value 原文。
   */
  const [pickedCkpt, setPickedCkpt] = useState('');
  const [pluginOptions, setPluginOptions] = useState<SearchOption[]>([]);

  /*
   * 模型选中入口（表单与「将要执行」共用）：单模型输入——命中本机训练 ckpt 时
   * 自动分流，用户不感知：full 断点 model 直接填路径；LoRA 断点经 lineage.json
   * 自动配出训练底座（model）并把断点路径写进 adapters（无输入框，仅命令预览
   * 体现）。后改 model 不自动清 adapters。
   */
  const pickModel = (v: string) => {
    const hit = ckptPick(ckptMap, v);
    const next = hit ? hit.model : v;
    setModel(next);
    /* 自动跟随模式下部署名取模型尾段（与后端推导同式）；手填过则保留用户起的名字 */
    if (servedNameAuto.current) setServedName(next.split('/').pop() || '');
    if (hit) {
      setPickedCkpt(ckptOption(ckptMap[v]).label ?? '');
      if (hit.adapters) setAdapters([hit.adapters]);
    } else {
      setPickedCkpt('');
    }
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
   * 两个带参入口：?from=<部署任务 id>「以此为模板新建」预填该部署的参数
   * （端口留 0 让新任务自选，避免与模板本体抢同一端口）；?model=<路径> 是
   * 导出详情页「去部署」带来的产物目录，只预填模型字段。任务不存在（TrainBench
   * 重启后内存表清空）时静默退化为普通新建。
   */
  useEffect(() => {
    const from = searchParams.get('from');
    const presetModel = searchParams.get('model');
    /* AI 预填与带参入口互斥：带了预填就不回填 URL 预设 */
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
        /* 后端暂不可达：保持空表单 */
      });
  }, [searchParams]);

  /*
   * 首页 AI 创建工具带来的预填：mount 时读取（读取即清），字段缺失静默忽略。
   * 选卡两形态互斥：卡号列表（本机）或卡数（集群），优先卡号列表。
   */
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
    /* AI 预填的 Ray 集群地址：独立分支（可与卡数同传），函数式更新不覆盖上面装配的档位 */
    if (typeof f.ray_address === 'string' && f.ray_address.trim()) {
      setGpuSel((prev) => ({ ...prev, rayAddress: f.ray_address as string }));
    }
    /* AI 预填的并行度：>1/true 才收，函数式合并不覆盖上面已装配的值 */
    setParallel((prev) => ({
      tp: Number.isInteger(f.tp) && (f.tp as number) > 1 ? (f.tp as number) : prev.tp,
      pp: Number.isInteger(f.pp) && (f.pp as number) > 1 ? (f.pp as number) : prev.pp,
      ep: f.ep === true ? true : prev.ep,
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* 卡数：本机模式取勾选数，集群模式取声明的卡数；进 --nproc_per_node */
  const nproc = gpuSel.mode === 'local' ? gpuSel.cards.length : (gpuSel.count ?? 0);
  /* 合并只在真的挂着 adapter（选中 LoRA ckpt 联动写入）时生效：全量模型时开关置灰 */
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
      /* 部署名跟随输入框；留空则与后端同式推导 basename（预览如实展示将生效的名字） */
      `    --served_model_name ${servedName.trim() || model.trim().split('/').pop() || t('dp.cmdServedName')} \\`,
      ...(adapters.length ? [`    --adapters ${adapters.join(' ')} \\`] : []),
      /* merging 只在真的挂着 adapter 时为真：选的是全量模型时开关置灰且不生效 */
      ...(merging ? ['    --merge_lora true \\'] : []),
      ...(plugins.length ? [`    --external_plugins ${plugins.join(' ')} \\`] : []),
      ...(nproc > 1 ? [`    --nproc_per_node ${nproc} \\`] : []),
      ...pFlags.map((f) => `    ${f} \\`),
      /* 集群档指定了 Ray 地址：--ray_address 连接已有集群（空 = 任务内独立集群，不显示） */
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
        /* 两模式互斥：本机给卡号列表，集群给卡数 */
        ...(gpuSel.mode === 'local'
          ? gpuSel.cards.length
            ? { gpus: gpuSel.cards }
            : {}
          : gpuSel.count
            ? { gpuCount: gpuSel.count }
            : {}),
        /* 集群档的 Ray 集群地址：填了才传（空 = 任务内独立集群） */
        ...(gpuSel.mode === 'cluster' && gpuSel.rayAddress.trim()
          ? { rayAddress: gpuSel.rayAddress.trim() }
          : {}),
        /* 并行度：TP/PP >1、EP 开启才传（服务端按引擎映射旗标） */
        ...(parallel.tp > 1 ? { tp: parallel.tp } : {}),
        ...(parallel.pp > 1 ? { pp: parallel.pp } : {}),
        ...(parallel.ep ? { ep: true } : {}),
      });
      /* 启动即记入侧栏「最近」；任务 id 作去重键，重复启动别的部署不挤掉它 */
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

  /* 交给 AI 助手的字段（单模型语义：adapter 经 ckpt 联动自动配，不再单独暴露） */
  const fields: ConfigField[] = [
    { key: 'model', label: t('dp.modelLabel'), value: model, apply: pickModel },
    {
      key: 'served_name',
      label: t('dp.servedName'),
      /* 展示实际生效值（空 = 后端推导 basename），与命令预览同源 */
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
        /*
         * space(展览)模式创建置灰:部署会在运行机 spawn vLLM 常驻占 GPU,
         * 服务端已一律 403(vite.config.ts expo 防线);入口保留、悬停说明。
         * TooltipTrigger 包一层 span——disabled 按钮不冒泡 hover 事件。
         */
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
                  /* 注册表上千条：空输入不弹全量清单，键入后展示搜索结果（与训练页同款） */
                  searchOnly
                />
              </Field>
              <Field label={t('dp.servedName')} hint={t('dp.servedNameHint')}>
                <Input
                  className="w-80"
                  value={servedName}
                  onChange={(e) => {
                    setServedName(e.target.value);
                    /* 清空视为回到自动跟随；非空手填后换选模型不再覆盖 */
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
                {/* 开关带状态字（一格网格里只放一枚 Switch 会显得空）；无 adapter（全量模型）时置灰，checked 显示实际生效值 */}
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
      assistantIntro={prefill?.context ? prefillIntro('部署', prefill) : undefined}
      assistantConv={prefill?.context?.conv}
      assistantModel={prefill?.context?.model}
    />
  );
}
