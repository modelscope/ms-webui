import { useEffect, useRef, useState } from 'react';
import { cn } from 'cn';
import { NumberInput, SegmentedControl } from '@/components/FormField';
import { Input } from '@/components/ui/input';
import { useT } from '@/i18n';
import { listGpus, type GpuInfo } from '@/api/deploy';

/** 显卡分配的三种模式：本机选卡、声明卡数，或 remote（twinkle-server 端点） */
export interface GpuSelection {
  mode: 'local' | 'cluster' | 'remote';
  /** local：选中的本机卡号 */
  cards: number[];
  /** cluster：只声明张数不挑具体卡（本机直跑由驱动分配；ray 集群由调度器分配） */
  count: number | undefined;
  /** remote：twinkle-server 地址（模型常驻 server，训练经 twinkle_client 打过去） */
  serverUrl: string;
  /** remote：server 的 api key；空/无鉴权的 server 可留空 */
  serverApiKey: string;
  /**
   * cluster：Ray 集群地址（训练经 RAY_ADDRESS 环境变量、部署经 --ray_address
   * 连接已有集群）；空 = 不指定，任务内起独立集群（auto/本机 head）。
   */
  rayAddress: string;
}

export const EMPTY_GPU_SELECTION: GpuSelection = {
  mode: 'local', cards: [], count: undefined, serverUrl: '', serverApiKey: '', rayAddress: '',
};

/** 一张 GPU 的选择卡片：型号 + 显存占用条，点击切换选中 */
function GpuCard({
  gpu,
  active,
  onToggle,
}: {
  gpu: GpuInfo;
  active: boolean;
  onToggle: () => void;
}) {
  const { t } = useT();
  const busy = gpu.total > 0 && gpu.used / gpu.total > 0.5;
  return (
    <button
      type="button"
      onClick={onToggle}
      className={cn(
        'border-border bg-card flex flex-col gap-1.5 rounded-lg border p-2.5 text-left transition-colors',
        active ? 'border-primary bg-primary/8' : 'hover:border-foreground/20',
      )}
    >
      <div className="flex w-full items-center justify-between gap-2">
        <span className="text-foreground text-[13px] font-medium">GPU {gpu.index}</span>
        {busy && <span className="text-state-failed text-[11px]">{t('gpu.busy')}</span>}
      </div>
      <span className="text-muted-foreground w-full truncate text-[11px]">{gpu.name}</span>
      {/* 显存占用条：满的那截跟着占用率换色，一眼看出哪张卡能用 */}
      <div className="bg-muted h-1.5 w-full overflow-hidden rounded-full">
        <div
          className={cn('h-full rounded-full', busy ? 'bg-state-failed/70' : 'bg-primary/60')}
          style={{ width: `${gpu.total > 0 ? Math.min(100, (gpu.used / gpu.total) * 100) : 0}%` }}
        />
      </div>
      <span className="text-muted-foreground tabular text-[11px]">
        {Math.round(gpu.used / 1024)} / {Math.round(gpu.total / 1024)} GiB
      </span>
    </button>
  );
}

/**
 * 显卡分配选择器：部署与训练的新建页共用。
 *
 * 三种模式互斥——本机选卡给出的是「用哪几张」（卡号进 CUDA_VISIBLE_DEVICES），
 * 声明卡数给出的是「要几张」（不挑具体卡：本机直跑由驱动分配，ray 集群等由
 * 调度器决定实际落在哪些卡上），remote 给出的是 twinkle-server 端点
 * （模型常驻 server，不占本机卡，训练经 twinkle_client 走 HTTP）。组件自己探测
 * 本机 GPU 并默认勾第一张空闲卡；探测不到（无 nvidia-smi / 无卡）时本机模式
 * 退化为「不设卡限制」。
 */
export function GpuPicker({
  value,
  onChange,
  allowLocal = true,
  allowCluster = true,
  allowRemote = false,
  allowRayAddress = false,
}: {
  value: GpuSelection;
  onChange: (v: GpuSelection) => void;
  /** false = 不展示本机选卡档（训练锁集群调度时：本机卡号对集群无意义） */
  allowLocal?: boolean;
  /** false = 只本机选卡（代码训练等场景：声明卡数没有注入落点，不展示以免静默失效） */
  allowCluster?: boolean;
  /** false = 不展示 remote 档（默认：只有画布编排页的图会话消费 remote 端点） */
  allowRemote?: boolean;
  /** false = cluster 档不展示 Ray 集群地址输入（导出等无 ray 场景的页面） */
  allowRayAddress?: boolean;
}) {
  const [gpus, setGpus] = useState<GpuInfo[]>([]);
  const { t } = useT();
  /* effect 只跑一次，但自动选卡要读「最新」选择（用户可能已切到集群模式），用 ref 保存 */
  const valueRef = useRef(value);
  valueRef.current = value;

  useEffect(() => {
    listGpus()
      .then((list) => {
        setGpus(list);
        /* 默认勾第一张看起来空闲的卡；全忙就勾第一张，让用户自己换 */
        const free = list.find((g) => g.total > 0 && g.used / g.total <= 0.5) ?? list[0];
        if (free && valueRef.current.mode === 'local' && !valueRef.current.cards.length) {
          onChange({ ...valueRef.current, cards: [free.index] });
        }
      })
      .catch(() => setGpus([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggle = (index: number) =>
    onChange({
      ...value,
      cards: value.cards.includes(index)
        ? value.cards.filter((i) => i !== index)
        : [...value.cards, index].sort((a, b) => a - b),
    });

  /* 档位清单随开关装配：只剩一档时不渲染切换条，直接呈现该档内容 */
  const modeOptions = [
    ...(allowLocal ? [{ value: 'local', label: t('gpu.local') }] : []),
    ...(allowCluster ? [{ value: 'cluster', label: t('gpu.cluster') }] : []),
    ...(allowRemote ? [{ value: 'remote', label: t('gpu.remote') }] : []),
  ];

  return (
    <div className="flex flex-col gap-3">
      {modeOptions.length > 1 && (
        <SegmentedControl
          value={value.mode}
          onChange={(mode) => onChange({ ...value, mode: mode as GpuSelection['mode'] })}
          options={modeOptions}
        />
      )}
      {value.mode === 'remote' && allowRemote ? (
        <div className="flex flex-col gap-2">
          <label className="block">
            <span className="text-muted-foreground mb-1 block text-xs">{t('gpu.serverUrl')}</span>
            <Input
              className="h-8"
              placeholder="http://127.0.0.1:8000"
              value={value.serverUrl}
              onChange={(e) => onChange({ ...value, serverUrl: e.target.value })}
            />
          </label>
          <label className="block">
            <span className="text-muted-foreground mb-1 block text-xs">{t('gpu.serverApiKey')}</span>
            <Input
              className="h-8"
              type="password"
              placeholder={t('gpu.serverApiKeyOptional')}
              value={value.serverApiKey}
              onChange={(e) => onChange({ ...value, serverApiKey: e.target.value })}
            />
          </label>
          <p className="text-muted-foreground text-[11px] leading-4">{t('gpu.remoteHint')}</p>
        </div>
      ) : (value.mode === 'local' && allowLocal) || !allowCluster ? (
        gpus.length ? (
          <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
            {gpus.map((g) => (
              <GpuCard
                key={g.index}
                gpu={g}
                active={value.cards.includes(g.index)}
                onToggle={() => toggle(g.index)}
              />
            ))}
          </div>
        ) : (
          <div className="text-muted-foreground text-[13px] leading-5">
            {t('gpu.noLocal')}
            {allowCluster && t('gpu.clusterHint')}.
          </div>
        )
      ) : (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2.5">
            <NumberInput
              className="w-30"
              value={value.count}
              onChange={(count) => onChange({ ...value, count })}
              min={1}
            />
            <span className="text-muted-foreground text-xs">{t('gpu.cardsUnit')}</span>
          </div>
          {allowRayAddress && (
            <label className="block">
              <span className="text-muted-foreground mb-1 block text-xs">{t('gpu.rayAddress')}</span>
              <Input
                className="h-8"
                placeholder={t('gpu.rayAddressPh')}
                value={value.rayAddress}
                onChange={(e) => onChange({ ...value, rayAddress: e.target.value })}
              />
            </label>
          )}
        </div>
      )}
    </div>
  );
}
