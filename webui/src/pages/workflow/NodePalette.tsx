// Copyright (c) ModelScope Contributors. All rights reserved.

import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { Hint } from '@/components/Hint';
import { Input } from '@/components/ui/input';
import { CATEGORY_ORDER, NODE_TYPE_LIST, PORT_TYPES, nodeLabel } from './nodeTypes';
import { portRoleOf } from './registryDocs';
import type { NodeTypeDef } from './nodeTypes';
import { useT } from '@/i18n';

/** Left component palette. Two ways to add: drag onto the canvas (HTML5 DnD, dataTransfer carries the type key) or click to add at the canvas center. */
export function NodePalette({ onAdd }: { onAdd: (typeKey: string) => void }) {
  const [kw, setKw] = useState('');
  const { t } = useT();

  const grouped = useMemo(() => {
    const hit = NODE_TYPE_LIST.filter(
      (d) => kw === '' || d.label.includes(kw) || d.labelKey?.includes(kw) || d.key.includes(kw.toLowerCase()),
    );
    return CATEGORY_ORDER.map((c) => ({
      category: c,
      items: hit.filter((d) => d.category === c),
    })).filter((g) => g.items.length > 0);
  }, [kw]);

  return (
    <div className="bg-sidebar border-sidebar-border flex w-54 flex-none flex-col overflow-hidden border-e">
      <div className="px-2.5 pt-2.5 pb-2">
        <div className="text-sidebar-foreground/45 mb-2 ps-0.5 text-xs">{t('wf.paletteTitle')}</div>
        {/* The search icon overlays the input, so the input reserves left padding */}
        <div className="relative">
          <Search className="text-sidebar-foreground/45 pointer-events-none absolute start-2 top-1/2 size-3 -translate-y-1/2" />
          <Input
            value={kw}
            onChange={(e) => setKw(e.target.value)}
            placeholder={t('wf.paletteSearch')}
            className="text-sidebar-foreground placeholder:text-sidebar-foreground/40 h-8 border-white/10 bg-white/6 ps-7 text-[13px]"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-2 pb-3">
        {grouped.map((g) => (
          <div key={g.category} className="mb-3">
            <div className="text-sidebar-foreground/45 px-1 pt-1.5 pb-1 text-[11px] tracking-wide">
              {t(g.category)}
            </div>
            {g.items.map((d) => (
              <PaletteItem key={d.key} def={d} onAdd={onAdd} />
            ))}
          </div>
        ))}
      </div>

      <div className="border-sidebar-border text-sidebar-foreground/45 flex-none border-t px-3 py-2.5 text-[11.5px] leading-[17px]">
        {t('wf.paletteFoot')}
      </div>
    </div>
  );
}

function PaletteItem({ def, onAdd }: { def: NodeTypeDef; onAdd: (k: string) => void }) {
  const { t } = useT();
  /** One line per port, 'type: role' — the type says what it accepts, the registry role says what the wire does in the algorithm; two-column grid: port names align to the widest, and the explanation column follows */
  const portLines = (ps: NodeTypeDef['inputs']) => (
    <div className="grid grid-cols-[max-content_1fr] gap-x-2 gap-y-0.5">
      {ps.flatMap((p) => [
        <span key={p.key} className="flex-none">{t(PORT_TYPES[p.type].label)}</span>,
        <span key={`${p.key}-role`} className="opacity-75">{portRoleOf(p.role ?? '') || '—'}</span>,
      ])}
    </div>
  );

  return (
    <Hint
      side="right"
      title={
        <div className="text-xs leading-[18px]">
          {def.hint && <div className="mb-0.5">{t(def.hint)}</div>}
          <div className="mt-1 space-y-1.5">
            {/* An empty in/out side is omitted entirely: showing 'in -' for output-only components (datasets) is noise */}
            {def.inputs.length > 0 && (
              <div>
                <div className="font-medium">{t('wf.paletteIoIn')}</div>
                {portLines(def.inputs)}
              </div>
            )}
            {def.outputs.length > 0 && (
              <div>
                <div className="font-medium">{t('wf.paletteIoOut')}</div>
                {portLines(def.outputs)}
              </div>
            )}
          </div>
        </div>
      }
    >
      {/* Hover feedback was attached to a class named palette-item that is defined nowhere in the project, so panel items never had feedback. Written explicitly here. */}
      <div
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData('application/swift-node', def.key);
          e.dataTransfer.effectAllowed = 'copy';
        }}
        onClick={() => onAdd(def.key)}
        className="text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground flex h-8 cursor-grab items-center gap-2.5 rounded-lg px-2 text-[13px] transition-colors select-none"
      >
        {/* Left color bar: same color as the node title bar, so you know what you'll get before dragging */}
        <span
          className="h-[17px] w-1 flex-none rounded-sm"
          style={{ background: def.color }}
        />
        <span className="inline-flex flex-none [&>svg]:size-3.5" style={{ color: def.color }}>
          {def.icon}
        </span>
        <span className="truncate">{nodeLabel(def, t)}</span>
      </div>
    </Hint>
  );
}
