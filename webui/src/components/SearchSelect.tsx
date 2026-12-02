import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { useT } from '@/i18n';

/** 搜索候选的统一形状：value 是落进命令行的值，label/hint 仅辅助展示 */
export interface SearchOption {
  value: string;
  label?: string;
  hint?: string;
}

function matches(option: SearchOption, q: string): boolean {
  const query = q.trim().toLowerCase();
  if (!query) return true;
  return (
    option.value.toLowerCase().includes(query) ||
    (option.label ?? '').toLowerCase().includes(query) ||
    (option.hint ?? '').toLowerCase().includes(query)
  );
}

/** 过滤后的候选（空关键词时截断到前 50 条，避免一次渲染几百条 DOM） */
function filterOptions(
  options: SearchOption[],
  q: string,
  mode: 'substring' | 'prefix' = 'substring',
): SearchOption[] {
  const query = q.trim().toLowerCase();
  const hit = options.filter((o) =>
    /* prefix：候选按 value 前缀命中（短词表场景，输入 t 不再命中 dataset）；
       substring：子串包含（搜 jev 命中 open_jev_* 这类中段匹配，全站默认） */
    mode === 'prefix' ? o.value.toLowerCase().startsWith(query) : matches(o, q),
  );
  return query ? hit : hit.slice(0, 50);
}

/**
 * 可搜索下拉 + 自由输入的单值选择器。
 *
 * 候选来自 /api/catalog 等清单；用户键入的任意值（本地路径、清单外的 hub id）
 * 原样保留——「下拉是捷径，不是白名单」。失焦收起下拉，但不清空输入。
 */
export function SearchSelect({
  value,
  onChange,
  options,
  placeholder,
  allowCustom = true,
  display,
  onEditingChange,
  searchOnly = false,
}: {
  value: string;
  onChange: (v: string) => void;
  options: SearchOption[];
  placeholder?: string;
  /** false = 只允许候选里的值（如二选一引擎），输入不匹配时按钮不可用 */
  allowCustom?: boolean;
  /*
   * Caption rendered under the input (never inside it): when picking a local ckpt the
   * pages write the base model / path into `value`, so the input alone cannot tell two
   * checkpoints of one base model apart. The caption names the picked checkpoint; the
   * page clears it by dropping the prop once the user edits the value.
   * Not passed = no caption (existing behaviour unchanged).
   */
  display?: string;
  /** 聚焦/键入时为 true，选中候选或失焦为 false（面板据此暂停远端探测）。 */
  onEditingChange?: (editing: boolean) => void;
  /**
   * true = 纯搜索形态：候选清单太大（如上千个 hub 模型），空输入弹全量前 50 条
   * 只是噪音——聚焦不弹下拉、清空输入即收起，键入后才展示按输入过滤的搜索结果。
   */
  searchOnly?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  /*
   * 弹层走 Portal（fixed 定位）：外层任何 overflow-hidden 容器（如新建页
   * 的 Panel 卡片）都会裁掉容器内 absolute 弹层，Portal 出去才真正可见。
   * 坐标取输入框的视口矩形，滚动/缩放时同步重算。
   */
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);
  /* 手动编辑过的字段放弃覆盖文本（用户改了底座名就别再替他显示旧 ckpt 名） */
  const [edited, setEdited] = useState(false);
  const shown = !edited && display ? display : value;

  const { t } = useT();
  const filtered = useMemo(() => filterOptions(options, value), [options, value]);
  const exact = options.some((o) => o.value === value);

  /* 点在组件外才收起：onBlur 会先于候选项的 click 触发，用 mousedown 抢跑。
   * Portal 后弹层不在 rootRef 里，点候选项要靠 panelRef 一并豁免。 */
  const closeOnOutside = (e: MouseEvent) => {
    const target = e.target as Node;
    if (!rootRef.current?.contains(target) && !panelRef.current?.contains(target)) setOpen(false);
  };

  const openMenu = () => {
    /* 纯搜索形态：空输入没有可展示的「搜索结果」，聚焦不弹（键入后 onChange 再开） */
    if (searchOnly && !value.trim()) return;
    setRect(inputRef.current?.getBoundingClientRect() ?? null);
    setOpen(true);
    document.addEventListener('mousedown', closeOnOutside);
  };

  /* 弹层已脱离滚动流：任何滚动（capture 抓内部滚动容器）与窗口缩放都重算坐标 */
  useEffect(() => {
    if (!open) return;
    const sync = () => setRect(inputRef.current?.getBoundingClientRect() ?? null);
    window.addEventListener('scroll', sync, true);
    window.addEventListener('resize', sync);
    return () => {
      window.removeEventListener('scroll', sync, true);
      window.removeEventListener('resize', sync);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <Input
        ref={inputRef}
        value={shown}
        placeholder={placeholder}
        onFocus={() => {
          openMenu();
          onEditingChange?.(true);
        }}
        onBlur={() => {
          onEditingChange?.(false);
          document.removeEventListener('mousedown', closeOnOutside);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false);
          /* 输入法组词中的 Enter 是选字，不当选中（与同文件自定义分支同一判据） */
          if (e.key === 'Enter' && !allowCustom && !e.nativeEvent.isComposing) {
            e.preventDefault();
            const hit = filtered[0];
            if (hit) onChange(hit.value);
            setOpen(false);
          }
        }}
        onChange={(e) => {
          setEdited(true);
          onChange(e.target.value);
          onEditingChange?.(true);
          setOpen(true);
        }}
        className="h-8 text-[13px]"
      />
      {/* searchOnly 下输入被删光时一并收起（open 状态留着，再键入即恢复展示搜索结果） */}
      {open && filtered.length > 0 && rect && (!searchOnly || !!value.trim()) && createPortal(
        <div
          ref={panelRef}
          className="bg-popover border-border fixed z-50 max-h-64 overflow-auto rounded-md border shadow-md"
          style={{ top: rect.bottom + 4, left: rect.left, width: rect.width }}
        >
          {filtered.map((o) => (
            <button
              key={o.value}
              type="button"
              className="hover:bg-secondary/60 flex w-full items-baseline justify-between gap-3 px-3 py-1.5 text-left text-[13px]"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onChange(o.value);
                onEditingChange?.(false);
                setOpen(false);
              }}
            >
              <span className="text-foreground truncate">{o.label ?? o.value}</span>
              {o.hint && <span className="text-muted-foreground flex-none text-[11px]">{o.hint}</span>}
            </button>
          ))}
          {!allowCustom && !exact && (
            <div className="text-muted-foreground border-border/60 border-t px-3 py-1.5 text-[12px]">
              {t('select.pick')}
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}

/**
 * Tag 式多值输入（训练数据集等 list 参数）：已选值排成 chip，输入框实时
 * 过滤候选，Enter / 点击候选追加；也接受任意自由值（本地路径、`id#N` 采样
 * 写法）。chip 上的 × 删除该值。
 */
export function TagInput({
  values,
  onChange,
  options,
  placeholder,
  emptyHint,
  allowCustom = true,
  filterMode = 'substring',
}: {
  values: string[];
  onChange: (v: string[]) => void;
  options: SearchOption[];
  placeholder?: string;
  /**
   * 候选清单为空时聚焦显示的一行说明。清单来自外部登记（如插件页）时，
   * 空清单会让下拉整个消失——用户不知道「这里本可以选」，需要明示。
   */
  emptyHint?: string;
  /**
   * 能否输入候选之外的自由值（默认能：脚本参数、训练参数等靠它）。关掉即
   * 纯下拉选择——输入行只用于过滤候选，回车选过滤后第一条，未命中不算数。
   */
  allowCustom?: boolean;
  /** 候选匹配模式：substring=子串包含（默认）；prefix=按 value 前缀，适合 kind 这类短词表 */
  filterMode?: 'substring' | 'prefix';
}) {
  const { t } = useT();
  const [draft, setDraft] = useState('');
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  /* 弹层 Portal 化的坐标基准与豁免集合同 SearchSelect：对齐输入行、
     滚动/缩放重算、外部点击判定带上 panelRef */
  const rowRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);

  const filtered = useMemo(
    () => filterOptions(options, draft, filterMode).filter((o) => !values.includes(o.value)),
    [options, draft, values, filterMode],
  );

  const add = (v: string) => {
    const t = v.trim();
    if (t && !values.includes(t)) onChange([...values, t]);
    setDraft('');
  };

  const closeOnOutside = (e: MouseEvent) => {
    const target = e.target as Node;
    if (!rootRef.current?.contains(target) && !panelRef.current?.contains(target)) setOpen(false);
  };

  useEffect(() => {
    if (!open) return;
    const sync = () => setRect(rowRef.current?.getBoundingClientRect() ?? null);
    window.addEventListener('scroll', sync, true);
    window.addEventListener('resize', sync);
    return () => {
      window.removeEventListener('scroll', sync, true);
      window.removeEventListener('resize', sync);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="border-border focus-within:border-ring/40 min-h-8 rounded-md border p-1">
      {values.length > 0 && (
        <div className="mb-1 flex flex-wrap gap-1">
          {values.map((v) => (
            <span
              key={v}
              className="bg-secondary text-foreground inline-flex max-w-full items-center gap-1 rounded px-1.5 py-0.5 text-[12px]"
            >
              {/* 候选里带 label 时 chip 显示 label（如插件显示登记名），自由值显示原文 */}
              <span className="truncate">
                {options.find((o) => o.value === v)?.label ?? v}
              </span>
              <button
                type="button"
                aria-label={t('select.removeTag', { value: v })}
                className="text-muted-foreground hover:text-foreground flex-none cursor-pointer"
                onClick={() => onChange(values.filter((x) => x !== v))}
              >
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
      )}
      <div ref={rowRef} className="relative">
        <input
          value={draft}
          placeholder={values.length ? t(allowCustom ? 'select.continue' : 'select.pick') : placeholder}
          className="text-foreground placeholder:text-muted-foreground h-7 w-full bg-transparent px-1 text-[13px] outline-none"
          onFocus={() => {
            setRect(rowRef.current?.getBoundingClientRect() ?? null);
            setOpen(true);
            document.addEventListener('mousedown', closeOnOutside);
          }}
          onBlur={() => document.removeEventListener('mousedown', closeOnOutside)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              /* 自由值原文收进 chip；仅选择模式跟随同文件 SearchSelect：选过滤后第一条，未命中不算数 */
              if (allowCustom) add(draft);
              else if (filtered[0]) add(filtered[0].value);
            } else if (e.key === 'Backspace' && !draft && values.length) {
              onChange(values.slice(0, -1));
            } else if (e.key === 'Escape') {
              setOpen(false);
            }
          }}
          onChange={(e) => {
            setDraft(e.target.value);
            setOpen(true);
          }}
        />
        {open && (filtered.length > 0 || emptyHint) && rect && createPortal(
          filtered.length > 0 ? (
            <div
              ref={panelRef}
              className="bg-popover border-border fixed z-50 max-h-56 overflow-auto rounded-md border shadow-md"
              style={{ top: rect.bottom + 2, left: rect.left, width: rect.width }}
            >
              {filtered.slice(0, 50).map((o) => (
                <button
                  key={o.value}
                  type="button"
                  className="hover:bg-secondary/60 flex w-full items-baseline justify-between gap-3 px-3 py-1.5 text-left text-[13px]"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => add(o.value)}
                >
                  <span className="text-foreground truncate">{o.label ?? o.value}</span>
                  {o.hint && <span className="text-muted-foreground flex-none text-[11px]">{o.hint}</span>}
                </button>
              ))}
            </div>
          ) : (
            /* 空清单也要有反馈：一行不可点的说明，告诉用户候选从哪来、还能手输 */
            <div
              ref={panelRef}
              className="text-muted-foreground border-border bg-popover fixed z-50 rounded-md border px-3 py-1.5 text-[12px] shadow-md"
              style={{ top: rect.bottom + 2, left: rect.left, width: rect.width }}
            >
              {emptyHint}
            </div>
          ),
          document.body,
        )}
      </div>
    </div>
  );
}
