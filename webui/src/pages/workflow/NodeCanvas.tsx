// Copyright (c) ModelScope Contributors. All rights reserved.

import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import {
  Background,
  BackgroundVariant,
  ControlButton,
  Controls,
  Handle,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useConnection,
  useReactFlow,
  useStoreApi,
} from '@xyflow/react';
import type {
  Connection,
  ConnectionState,
  Edge,
  FitViewOptions,
  Node,
  NodeProps,
  OnNodesChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  ArrowLeftRight,
  Bot,
  Check,
  Copy,
  FileText,
  Loader2,
  Lock,
  Maximize2,
  Minus,
  Play,
  Plus,
  TriangleAlert,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from 'cn';
import { Hint } from '@/components/Hint';
import { useT } from '@/i18n';
import { NODE_TYPES, NODE_W, PORT_TYPES, findPortOf, nodeDefOf, nodeDisplayName, nodeLabel, paramsOf } from './nodeTypes';
import type { TFn } from './nodeTypes';
import { ROLE_HINTS } from './registryNodes';
import { portRoleOf } from './registryDocs';
import type { GraphEdge, GraphFrame, GraphNode, PortDef } from './nodeTypes';

/** Padding between a frame and its members, so the frame does not hug the nodes */
const FRAME_PAD = 40;

/** Nominal node height: rough estimate of header + port rows + param rows. Frames are background annotations, not exact containers, so err on the large side. Preset layout (cardH in presets.ts) and the contract test must use the same formula. Coefficients measured on real cards: header 30 + 20 per port row + 19 per param row, plus 20 margin. */
function nominalHeight(node: GraphNode): number {
  const def = nodeDefOf(node);
  if (!def) return 220;
  return 72 + Math.max(def.inputs.length, def.outputs.length) * 20 + paramsOf(node).length * 19;
}

/** Display label of a port role: translated when a mapping exists, shown raw otherwise */
function roleText(role: string | undefined, t: TFn): string | undefined {
  if (!role) return undefined;
  const key = ROLE_HINTS[role];
  return key ? t(key) : portRoleOf(role);
}

/** Frame position: with members, wraps their bbox (recomputed each render, follows dragged nodes); without, falls back to manual coordinates, used when all members are deleted or none are declared. */
function frameBox(f: GraphFrame, nodes: GraphNode[]) {
  const members = f.memberIds?.length ? nodes.filter((n) => f.memberIds!.includes(n.id)) : [];
  if (!members.length) return { x: f.x, y: f.y, w: f.w, h: f.h };
  const x = Math.min(...members.map((n) => n.x)) - FRAME_PAD;
  const y = Math.min(...members.map((n) => n.y)) - FRAME_PAD;
  const w = Math.max(...members.map((n) => n.x)) + NODE_W + FRAME_PAD - x;
  const h = Math.max(...members.map((n) => n.y + nominalHeight(n))) + FRAME_PAD - y;
  return { x, y, w, h };
}

/** Node canvas. Translates the author-format graph into React Flow structure and renders nodes; pan, zoom, drag, connect, select and fit are delegated to React Flow. This is the only place the translation happens — everything else reads GraphNode / GraphEdge. */

/** Node data is the raw author-format node, used directly when rendering */
type SwiftNodeData = { node: GraphNode };
type FrameNodeData = { frame: GraphFrame };

/** Per-node actions go through context instead of node.data: callbacks in data change identity on every parent re-render, making every node a new object and rebuilding the whole graph. */
interface NodeActions {
  onRunNode: (id: string) => void;
  onOpenOutput?: (id: string) => void;
  onAskAi?: (id: string) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
  /** Flip the orientation of a sequential port pair (after-left/then-right <-> then-left/after-right) so the loop closes */
  onFlipNode: (id: string) => void;
  /** Rename custom component name in place (double-click on canvas title; empty string = clear, fall back to type name) */
  onRenameNode: (id: string, name: string) => void;
}
const ActionsCtx = createContext<NodeActions | null>(null);

/** Pending submit target node ('' = whole graph, null = none): while the session is starting, HTTP has not returned and node lights (polling-driven) have not started, so the clicked node spins immediately. Kept in a separate context so submit changes do not rebuild node objects. */
const SubmitTargetCtx = createContext<string | null>(null);

/** Reset view after switching examples: leave margins without zooming too far out, starting from the data-flow origin */
const FIT_ON_LOAD: FitViewOptions = { padding: 0.1, minZoom: 0.72, maxZoom: 1 };
/** Only fit the whole graph on manual 'fit' — the GRPO example is over two thousand pixels wide when expanded */
const FIT_ALL: FitViewOptions = { padding: 0.08, minZoom: 0.3, maxZoom: 1 };

export interface NodeCanvasProps {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** Edge scope of the current run; null means no run record yet, never inferred from node history. */
  activeEdges: string[] | null;
  usedEdges: string[];
  /** Loop frame. Drawn at the bottom layer, only marks 'this block reruns each step', not interactive */
  frames?: GraphFrame[];
  selected: string | null;
  onSelect: (id: string | null) => void;
  onMoveNode: (id: string, x: number, y: number) => void;
  onAddNode: (typeKey: string, x: number, y: number) => void;
  onConnect: (from: string, fromPort: string, to: string, toPort: string) => void;
  onRunNode: (id: string) => void;
  /** Pending submit target node: the clicked node spins immediately (without waiting for polling to light the running indicator) */
  submitTarget?: string | null;
  /** Open this node's output (jump to the inspector's output tab) */
  onOpenOutput?: (id: string) => void;
  /** Ask AI about this node */
  onAskAi?: (id: string) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
  /** Swap a sequential port pair (after/then) left/right so the loop closes */
  onFlipNode: (id: string) => void;
  /** Rename custom component name in place (double-click on canvas title; empty string = clear) */
  onRenameNode: (id: string, name: string) => void;
  /** Delete an edge. Selecting an edge and pressing Del goes here */
  onDeleteEdges?: (ids: string[]) => void;
  /** Fit the whole graph on value change; used to reset the view after switching examples */
  fitSignal?: number;
  /** The canvas writes the current viewport center (graph coordinates) here so palette clicks add nodes in view */
  viewCenterRef?: React.MutableRefObject<{ x: number; y: number }>;
}

/** React Flow hooks must be used inside the Provider, so the canvas body is wrapped */
export function NodeCanvas(props: NodeCanvasProps) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}

function Canvas({
  nodes,
  edges,
  activeEdges,
  usedEdges,
  frames = [],
  selected,
  onSelect,
  onMoveNode,
  onAddNode,
  onConnect,
  onRunNode,
  submitTarget = null,
  onOpenOutput,
  onAskAi,
  onDuplicate,
  onDelete,
  onFlipNode,
  onRenameNode,
  onDeleteEdges,
  fitSignal = 0,
  viewCenterRef,
}: NodeCanvasProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const { fitView, screenToFlowPosition, zoomIn, zoomOut } = useReactFlow();
  const store = useStoreApi();
  const { t } = useT();

  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  /* Reuse node object identities: unchanged nodes keep the previous reference. In controlled mode a new object triggers re-adopt; if ResizeObserver does not fire that frame (preview hidden, window unfocused), the node is stuck at visibility:hidden. With an unchanged reference RF skips re-adopt and the measurement is kept. Nodes whose reference necessarily changes (the dragged one, written back every frame) get the previous frame's measured read from the RF store's nodeLookup at construction time — adopt reads measured from the controlled object and keeps it when present, and handleBounds are preserved from the old internal node. An effect cannot be used: it runs after render while re-adopt happens during render, so the first read is always empty. */
  const lastFlow = useRef<Node[]>([]);
  const flowNodes = useMemo<Node[]>(
    () => {
      const prev = new Map(lastFlow.current.map((n) => [n.id, n]));
      const built: Node[] = [];
      /* The loop frame is a node at the bottom layer (zIndex -1 would drop it below the edge layer) so it follows pan/zoom without computing coordinates itself. With members it wraps their bbox (follows dragging); without, it uses manual coordinates. */
      built.push(
        ...frames.map((f): Node => {
          const box = frameBox(f, nodes);
          const p = prev.get(`frame:${f.id}`);
          if (
            p &&
            p.position.x === box.x &&
            p.position.y === box.y &&
            p.width === box.w &&
            p.height === box.h &&
            (p.data as { frame: GraphFrame }).frame === f
          ) {
            return p;
          }
          return {
            id: `frame:${f.id}`,
            type: 'frame',
            position: { x: box.x, y: box.y },
            width: box.w,
            height: box.h,
            data: { frame: f },
            zIndex: -1,
            selectable: false,
            draggable: false,
            deletable: false,
            focusable: false,
            /* Pass all events through: clicking blank space inside the frame still drags the canvas */
            style: { pointerEvents: 'none' as const },
          };
        }),
      );
      built.push(
        ...nodes.map((n): Node => {
          const p = prev.get(n.id);
          if (
            p &&
            p.position.x === n.x &&
            p.position.y === n.y &&
            (p.data as { node: GraphNode }).node === n &&
            p.selected === (n.id === selected)
          ) {
            return p;
          }
          return {
            id: n.id,
            type: 'swift',
            position: { x: n.x, y: n.y },
            data: { node: n },
            selected: n.id === selected,
            measured: store.getState().nodeLookup.get(n.id)?.measured,
            /* Only the title bar drags the node; the body has clickable content */
            dragHandle: '.swift-node-header',
            style: { width: NODE_W },
          };
        }),
      );
      return built;
    },
    [nodes, frames, selected],
  );
  useEffect(() => {
    lastFlow.current = flowNodes;
  }, [flowNodes]);

  const flowEdges = useMemo<Edge[]>(
    () => {
      /* Edge flow of the actual runner within the current scope; a waiting downstream does not affect the upstream indicator. Used edges are steady-lit; out-of-scope and unused edges are dimmed, never borrowing historical node state. */
      const active = new Set(activeEdges ?? []);
      const used = new Set(usedEdges);
      return edges.map((ed) => {
        const src = byId.get(ed.from);
        const p = findPortOf(src, ed.fromPort, 'out');
        /* Edge color follows the port data type, not the node color — one glance tells what the wire carries */
        const color = p ? PORT_TYPES[p.type].color : '#6B7280';
        /* Empty-token edges only express ordering, not data: one step thinner and dashed to stand apart from data edges */
        const isCtrl = p?.type === 'CTRL';
        const flowing = active.has(ed.id) && src?.status === 'running';
        const dim = activeEdges !== null && !(flowing || (active.has(ed.id) && used.has(ed.id)));
        return {
          id: ed.id,
          source: ed.from,
          sourceHandle: ed.fromPort,
          target: ed.to,
          targetHandle: ed.toPort,
          /* When the source node is actually running, its outgoing edges in this run flow (animated is built into RF). */
          animated: flowing,
          style: {
            /* Set --xy-edge-stroke rather than stroke directly: an inline style would override RF's selected-color rule and selection would be invisible. */
            '--xy-edge-stroke': color,
            strokeWidth: isCtrl ? 2 : 3.5,
            strokeDasharray: isCtrl ? '6 5' : undefined,
            /* Edges need thickness on the dark dotted background; a single drop shadow suffices */
            filter: 'drop-shadow(0 0 2px rgba(0,0,0,0.85))',
            opacity: dim ? 0.3 : 1,
          } as CSSProperties,
        };
      });
    },
    [edges, byId, activeEdges, usedEdges],
  );

  /** Edge validity. The reason messages of the three checks are informative, so isValidConnection is not used (it only silently blocks). Let it connect, intercept in onConnect and show the reason. */
  const check = useCallback(
    (from: string, fromPort: string, to: string, toPort: string) => {
      if (from === to) return t('wf.errSelf');
      const a = byId.get(from);
      const b = byId.get(to);
      if (!a || !b) return t('wf.errNodeMissing');
      const pa = findPortOf(a, fromPort, 'out');
      const pb = findPortOf(b, toPort, 'in');
      if (!pa || !pb) return t('wf.errPortMissing');
      if (pa.type !== pb.type && !(pb.acceptedKinds ?? []).includes(pa.type)) {
        return t('wf.errTypeMismatch', { a: t(PORT_TYPES[pa.type].label), b: t(PORT_TYPES[pb.type].label) });
      }
      /* Locked nodes reject any hand-drawn edge. Trajectory filtering is one such case: its two data paths must enter and exit together and the advantage must be computed upstream. Breaking these fails training silently — types all match, so the checks above cannot catch it. */
      if (NODE_TYPES[b.type]?.lockedPorts) {
        return t('wf.errLockedTarget', { label: nodeLabel(NODE_TYPES[b.type], t) });
      }
      if (NODE_TYPES[a.type]?.lockedPorts) {
        return t('wf.errLockedSource', { label: nodeLabel(NODE_TYPES[a.type], t) });
      }
      return null;
    },
    [byId, t],
  );

  const handleConnect = useCallback(
    (c: Connection) => {
      if (!c.sourceHandle || !c.targetHandle) return;
      const err = check(c.source, c.sourceHandle, c.target, c.targetHandle);
      if (err) toast.warning(err);
      else onConnect(c.source, c.sourceHandle, c.target, c.targetHandle);
    },
    [check, onConnect],
  );

  /* Size changes are tracked by RF internally; selection is controlled (written into flowNodes by selected), so only post-drag coordinates need writing back. In controlled mode, coordinates must be written back every frame during drag: RF does no optimistic position update (writing only on release left the node stuck until the mouse was let go). Measurement loss from per-frame re-adopt is covered by the measured fallback. */
  const handleNodesChange = useCallback<OnNodesChange>(
    (changes) => {
      for (const c of changes) {
        if (c.type === 'position' && c.position) {
          onMoveNode(c.id, Math.round(c.position.x), Math.round(c.position.y));
        }
      }
    },
    [onMoveNode],
  );

  /** Sync the viewport center outward; used when the palette adds a node */
  const syncCenter = useCallback(() => {
    const r = wrapRef.current?.getBoundingClientRect();
    if (!viewCenterRef || !r) return;
    const p = screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
    viewCenterRef.current = { x: Math.round(p.x), y: Math.round(p.y) };
  }, [screenToFlowPosition, viewCenterRef]);

  const firstFit = useRef(true);
  useEffect(() => {
    /* The first fit is left to <ReactFlow fitView>: nodes are not measured yet, so computing it here is inaccurate */
    if (firstFit.current) {
      firstFit.current = false;
      return;
    }
    fitView(FIT_ON_LOAD);
    syncCenter();
  }, [fitSignal, fitView, syncCenter]);

  /* RF's deleteKeyCode handles Del but not Cmd+D; keep a handler for the latter */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!selected || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'd') return;
      e.preventDefault();
      onDuplicate(selected);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected, onDuplicate]);

  const actions = useMemo<NodeActions>(
    () => ({
      onRunNode,
      onOpenOutput,
      onAskAi,
      onDuplicate,
      onDelete,
      onFlipNode,
      onRenameNode,
    }),
    [onRunNode, onOpenOutput, onAskAi, onDuplicate, onDelete, onFlipNode, onRenameNode],
  );

  /** Data types present in the current graph, for the legend */
  const legendTypes = useMemo(() => {
    const seen = new Set<string>();
    for (const ed of edges) {
      const src = byId.get(ed.from);
      const p = findPortOf(src, ed.fromPort, 'out');
      if (p) seen.add(p.type);
    }
    return [...seen] as (keyof typeof PORT_TYPES)[];
  }, [edges, byId]);

  const legendLabel = (pt: keyof typeof PORT_TYPES) => t(PORT_TYPES[pt].label);

  return (
    <div ref={wrapRef} className="bg-titlebar relative min-w-0 flex-1">
      <ActionsCtx.Provider value={actions}>
        <SubmitTargetCtx.Provider value={submitTarget}>
        <ReactFlow
          nodes={flowNodes}
          edges={flowEdges}
          nodeTypes={NODE_VIEWS}
          onNodesChange={handleNodesChange}
          onConnect={handleConnect}
          onNodesDelete={(deleted) => deleted.forEach((n) => onDelete(n.id))}
          onEdgesDelete={(deleted) => onDeleteEdges?.(deleted.map((e) => e.id))}
          /* Selection is driven by user clicks, not onSelectionChange. onSelectionChange reflects RF store state, and selected is written back into flowNodes, so each of our syncs re-triggers it in a loop; RF briefly clears selection between prop syncs, the callback fires with null, the right panel flickers, and the tab just set by openInspector gets bounced back to params. onNodeClick / onPaneClick only fire on real clicks. No id !== selected check: re-clicking the same node should reopen a closed panel. */
          onNodeClick={(_, n) => {
            if (n.type === 'swift') onSelect(n.id);
          }}
          onPaneClick={() => onSelect(null)}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes('application/swift-node')) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
          }}
          onDrop={(e) => {
            const key = e.dataTransfer.getData('application/swift-node');
            if (!key) return;
            e.preventDefault();
            const p = screenToFlowPosition({ x: e.clientX, y: e.clientY });
            /* Put the pointer in the middle of the title bar so it looks like drag-to-place */
            onAddNode(key, Math.round(p.x - NODE_W / 2), Math.round(p.y - 15));
          }}
          onInit={syncCenter}
          onMoveEnd={syncCenter}
          fitView
          fitViewOptions={FIT_ON_LOAD}
          deleteKeyCode={['Delete', 'Backspace']}
          minZoom={0.3}
          maxZoom={1.6}
          /* The canvas is always a dark shell like the sidebar, independent of the app theme */
          colorMode="dark"
          /* No coloring while dragging a wire: per-frame color changes re-render the whole graph, and compatible inputs are already highlighted */
          connectionLineStyle={{ strokeWidth: 3.5, stroke: 'rgba(255,255,255,0.8)', strokeDasharray: '7 6' }}
          attributionPosition="top-right"
        >
          {/* Dot grid: two layers of dots at different densities, like the previous two-layer radial-gradient */}
          <Background id="fine" variant={BackgroundVariant.Dots} gap={28} size={1.2} color="rgba(255,255,255,0.14)" />
          <Background id="coarse" variant={BackgroundVariant.Dots} gap={140} size={2.4} color="rgba(255,255,255,0.10)" />

          {/* Legend: only the data types actually used in the current graph; fifteen colors would go unread */}
          {legendTypes.length > 0 && (
            <Panel position="bottom-left">
              <div className="border-sidebar-border flex max-w-85 flex-wrap gap-x-3 gap-y-1 rounded-[10px] border bg-black/55 px-2.5 py-1.5 backdrop-blur-sm">
                {legendTypes.map((pt) => (
                  <span
                    key={pt}
                    className="text-sidebar-foreground/60 inline-flex items-center gap-1.5 text-[11px]"
                  >
                    <span
                      className="h-[3px] w-3.5 rounded-sm"
                      style={{ background: PORT_TYPES[pt].color }}
                    />
                    {legendLabel(pt)}
                  </span>
                ))}
              </div>
            </Panel>
          )}

          {/* The three buttons are custom rather than Controls' built-ins: the built-in tooltips are English-only */}
          <Controls showZoom={false} showFitView={false} showInteractive={false}>
            <ControlButton onClick={() => zoomOut()} title={t('wf.zoomOut')}>
              <Minus />
            </ControlButton>
            <ControlButton onClick={() => zoomIn()} title={t('wf.zoomIn')}>
              <Plus />
            </ControlButton>
            <ControlButton onClick={() => fitView(FIT_ALL)} title={t('wf.fitAll')}>
              <Maximize2 />
            </ControlButton>
          </Controls>
        </ReactFlow>
        </SubmitTargetCtx.Provider>
      </ActionsCtx.Provider>
    </div>
  );
}

/** Type and source node of the wire being dragged, used to highlight compatible input ports. Returns a string instead of an object: this selector recomputes on every pointer move, and a new object reference would re-render every node. */
function linkSelector(c: ConnectionState) {
  if (!c.inProgress || !c.fromHandle?.id) return '';
  const g = (c.fromNode.data as SwiftNodeData).node;
  /* A wire can start from an output port or search backward from an input port — guide both directions */
  const dir = c.fromHandle.type === 'source' ? 'out' : 'in';
  const p = findPortOf(g, c.fromHandle.id, dir);
  return p ? `${dir}|${p.type}|${g.id}` : '';
}

const HEADER_BTN =
  'inline-flex size-[18px] cursor-pointer items-center justify-center rounded text-white/85 transition-colors hover:bg-black/25 hover:text-white [&>svg]:size-3';

/** A single node: thick border + saturated title bar + port dots */
const SwiftNodeView = memo(function SwiftNodeView({ id, data, selected }: NodeProps) {
  /* nodeTypes only accepts the NodeProps signature; the generic is lost at this boundary, cast it back */
  const { node } = data as SwiftNodeData;
  const def = nodeDefOf(node) ?? NODE_TYPES[node.type];
  const act = useContext(ActionsCtx);
  const submitTarget = useContext(SubmitTargetCtx);
  const link = useConnection(linkSelector);
  const { t } = useT();
  const [linkDir, linkType, linkFrom] = link.split('|');

  /* Double-click the title to rename in place: Enter/blur commits, Esc cancels. A ref guard blocks the blur from unmount after Esc — otherwise cancel becomes commit and the empty string clears the name. */
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState('');
  const renamingRef = useRef(false);
  const beginRename = () => {
    renamingRef.current = true;
    setDraft(node.name ?? '');
    setRenaming(true);
  };
  const commitRename = () => {
    if (!renamingRef.current) return;
    renamingRef.current = false;
    act?.onRenameNode(id, draft);
    setRenaming(false);
  };
  const cancelRename = () => {
    renamingRef.current = false;
    setRenaming(false);
  };

  /* Same effective-params view as the inspector: the preset override subset does not hide registry defaults */
  const params = paramsOf(node);
  const code = node.code ?? def.code;
  const running = node.status === 'running';
  /** Submit pending (session start / graph update not acknowledged): spins like running */
  const pending = submitTarget === id;
  const hasOutput = node.status === 'done' || node.status === 'failed';
  /** Connections locked: no dragging from output ports; the title bar shows a lock with the reason in the tooltip */
  const locked = !!def.lockedPorts;
  /** Only nodes with sequential ports have an orientation to flip: forward after-left/then-right, reversed then-left/after-right */
  const hasCtrl = [...def.inputs, ...def.outputs].some((p) => p.type === 'CTRL');

  /* Port sides: data ports by convention (inputs left, outputs right); sequential ports (CTRL) read the pair orientation — reversed puts after in the right column and then in the left, so the segment under the loop lines up. */
  const sideOf = (p: PortDef, dir: 'in' | 'out') =>
    p.type === 'CTRL' && node.portSides?.[p.key]
      ? node.portSides[p.key]
      : dir === 'in'
        ? 'left'
        : 'right';
  const allPorts: Array<{ p: PortDef; dir: 'in' | 'out' }> = [
    ...def.inputs.map((p) => ({ p, dir: 'in' as const })),
    ...def.outputs.map((p) => ({ p, dir: 'out' as const })),
  ];
  const leftPorts = allPorts.filter((x) => sideOf(x.p, x.dir) === 'left');
  const rightPorts = allPorts.filter((x) => sideOf(x.p, x.dir) === 'right');

  return (
    /* No clipping: port Handle centers sit 7px outside the node boundary, overflow-hidden would cut the outer half-circle */
    <div
      className={cn(
        'bg-sidebar w-full rounded-xl border-2 select-none',
        selected ? 'shadow-2xl' : 'border-white/12 shadow-lg',
      )}
      style={
        selected
          ? { borderColor: def.color, boxShadow: `0 0 0 4px ${def.color}33, 0 14px 30px rgba(0,0,0,0.5)` }
          : undefined
      }
    >
      {/* Title bar: drag to move the node; top inner radius = outer 12px - 2px border, it keeps the rounded look itself now that the root container no longer clips */}
      <div
        className="swift-node-header flex h-[30px] cursor-grab items-center gap-[7px] rounded-t-[10px] px-2"
        style={{ background: def.color }}
      >
        <span className="inline-flex text-white/95 [&>svg]:size-3.5">{def.icon}</span>
        {renaming ? (
          /* Inline rename box: nodrag/nopan keep RF from treating it as a drag handle; stopPropagation blocks key bubbling — Delete/Backspace would otherwise be taken by RF as node deletion. */
          <input
            className="nodrag nopan min-w-0 flex-1 rounded bg-black/30 px-1.5 py-0.5 text-[12px] font-semibold text-white outline-none ring-1 ring-white/50"
            value={draft}
            autoFocus
            placeholder={nodeLabel(def, t)}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitRename}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') commitRename();
              else if (e.key === 'Escape') cancelRename();
            }}
          />
        ) : (
          <span
            className="min-w-0 flex-1 cursor-text truncate text-[12.5px] font-semibold tracking-wide text-white"
            title={t('wf.renameNodeHint')}
            onDoubleClick={beginRename}
          >
            {nodeDisplayName(node, def, t)}
          </span>
        )}

        <StatusDot status={node.status} />

        {locked && (
          <Hint title={t('wf.lockedHint')}>
            <span className="shrink-0 text-white/90 [&>svg]:size-3">
              <Lock />
            </span>
          </Hint>
        )}

        {/* Single-node actions. nodrag keeps RF from treating this as a drag handle; propagation is stopped so the node isn't selected by accident: 'view output' opens the panel on the output tab, and selection would bump it back to the params tab. Copy/delete appear on hover: the title bar is only 208px wide, with all five icons the node name is down to a single character. */}
        <div
          className="nodrag group/act flex shrink-0 gap-px"
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {hasCtrl && (
            <Hint title={t('wf.flipHint')}>
              <span
                className={cn(HEADER_BTN, !selected && 'opacity-0 group-hover/act:opacity-100')}
                onClick={() => act?.onFlipNode(id)}
              >
                <ArrowLeftRight />
              </span>
            </Hint>
          )}
          <Hint title={def.runnable ? t('wf.runNodeHint') : t('wf.declaredHint')}>
            <span className={HEADER_BTN} onClick={() => act?.onRunNode(id)}>
              {running || pending ? <Loader2 className="animate-spin" /> : <Play />}
            </span>
          </Hint>
          {act?.onOpenOutput && (
            <Hint title={hasOutput ? t('wf.outputHint') : t('wf.noOutputHint')}>
              <span
                className={cn(HEADER_BTN, !hasOutput && 'opacity-45')}
                onClick={() => act.onOpenOutput?.(id)}
              >
                <FileText />
              </span>
            </Hint>
          )}
          {act?.onAskAi && (
            <Hint title={t('wf.askAiHint')}>
              <span className={HEADER_BTN} onClick={() => act.onAskAi?.(id)}>
                <Bot />
              </span>
            </Hint>
          )}
          <Hint title={t('wf.duplicateHint')}>
            <span
              className={cn(HEADER_BTN, !selected && 'opacity-0 group-hover/act:opacity-100')}
              onClick={() => act?.onDuplicate(id)}
            >
              <Copy />
            </span>
          </Hint>
          <Hint title={t('wf.deleteHint')}>
            <span
              className={cn(HEADER_BTN, !selected && 'opacity-0 group-hover/act:opacity-100')}
              onClick={() => act?.onDelete(id)}
            >
              <X />
            </span>
          </Hint>
        </div>
      </div>

      {/* Port area. One column per side; the i-th data input and i-th data output align naturally. A flipped-side ordered port crosses to the tail of the other column; within a column, ports follow the order declared in the type. */}
      <div className="grid min-h-5.5 grid-cols-2 gap-x-2 pt-1.5">
        <div className="flex flex-col gap-[7px]">
          {leftPorts.map(({ p, dir }) => (
            <PortRow
              key={p.key}
              port={p}
              dir={dir}
              side="left"
              highlight={linkType === p.type && linkFrom !== id && (linkDir === 'out') === (dir === 'in')}
              roleHint={roleText(p.role, t)}
              connectable={dir === 'out' ? !locked : true}
            />
          ))}
        </div>
        <div className="flex flex-col gap-[7px]">
          {rightPorts.map(({ p, dir }) => (
            <PortRow
              key={p.key}
              port={p}
              dir={dir}
              side="right"
              highlight={linkType === p.type && linkFrom !== id && (linkDir === 'out') === (dir === 'in')}
              roleHint={roleText(p.role, t)}
              connectable={dir === 'out' ? !locked : true}
            />
          ))}
        </div>
      </div>

      {/* Code nodes show code, others show a param summary */}
      {code ? (
        <pre className="bg-titlebar mx-2 mt-1.5 mb-2.5 overflow-hidden rounded-lg border border-white/8 px-2 py-1.5 font-mono text-[11px] leading-[14px] text-[#C3C7D1]">
          {code}
        </pre>
      ) : (
        <div className="px-2.5 pt-0.5 pb-2.5">
          {params.map((p, i) => (
            <div
              key={`${p.label}-${i}`}
              className="flex justify-between gap-2 text-[11.5px] leading-[19px]"
            >
              <span className="text-sidebar-foreground/45 shrink-0">{p.label}</span>
              <span className="text-sidebar-foreground truncate font-mono">{p.value}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
});

function PortRow({
  port,
  dir,
  side,
  highlight,
  roleHint,
  connectable = true,
}: {
  port: PortDef;
  dir: 'in' | 'out';
  /** Which side the port is on: a flipped sequential port crosses to the other side, and the Handle sticks to that edge */
  side: 'left' | 'right';
  /** The dragged wire type matches: dot enlarges and glows */
  highlight?: boolean;
  /** Human-readable description of the port role: shown while wiring to answer 'what this wire does in the algorithm' */
  roleHint?: string;
  connectable?: boolean;
}) {
  const { t } = useT();
  const color = PORT_TYPES[port.type].color;
  const size = highlight ? 14 : 12;
  return (
    <div
      className={cn(
        'relative flex h-3.5 items-center gap-1.5',
        side === 'left' ? 'ps-2.5' : 'justify-end pe-2.5',
      )}
    >
      <Handle
        id={port.key}
        type={dir === 'in' ? 'target' : 'source'}
        position={side === 'left' ? Position.Left : Position.Right}
        isConnectableStart={connectable}
        title={
          dir === 'out'
            ? connectable
              ? t('wf.dragOut')
              : t('wf.lockedOut')
            : roleHint
              ? t('wf.portRole', { port: port.key, role: roleHint })
              : t('wf.dragIn')
        }
        style={{
          ...(side === 'left' ? { left: -7 } : { right: -7 }),
          top: '50%',
          transform: 'translateY(-50%)',
          width: size,
          height: size,
          minWidth: 0,
          minHeight: 0,
          background: color,
          /* Stroke uses the canvas background color so the dot looks embedded in the node edge */
          border: '2.5px solid var(--titlebar)',
          borderRadius: '50%',
          cursor: dir === 'out' && !connectable ? 'not-allowed' : undefined,
          boxShadow: highlight ? `0 0 0 3px ${color}66, 0 0 10px ${color}` : `0 0 0 1px ${color}`,
          transition: 'width 0.1s ease, height 0.1s ease, box-shadow 0.1s ease',
        }}
      />
      <span className="text-sidebar-foreground/60 text-[11px]">{port.label}</span>
      {highlight && roleHint && (
        <span
          className="rounded-full px-1.5 py-px text-[10px] font-medium leading-tight text-white"
          style={{ background: `${color}CC` }}
        >
          {roleHint}
        </span>
      )}
    </div>
  );
}

function StatusDot({ status }: { status: GraphNode['status'] }) {
  if (status === 'idle') return null;
  const icon = {
    running: <Loader2 className="animate-spin" />,
    done: <Check />,
    failed: <TriangleAlert />,
  }[status];
  return (
    <span
      className={cn(
        'inline-flex size-4 shrink-0 items-center justify-center rounded-full text-white [&>svg]:size-2.5',
        status === 'failed' ? 'bg-[#B03A3A]' : 'bg-white/20',
      )}
    >
      {icon}
    </span>
  );
}

function FrameNodeView({ data }: NodeProps) {
  const { frame } = data as FrameNodeData;
  const { t } = useT();
  const c = frame.color ?? '#6366F1';
  return (
    <div
      className="size-full rounded-2xl border-2 border-dashed"
      style={{ borderColor: `${c}88`, background: `${c}12` }}
    >
      <div className="absolute -top-3 left-3 flex max-w-[calc(100%-24px)] items-center gap-2">
        <span
          className="shrink-0 rounded-[7px] px-2.5 py-0.5 text-[11.5px] font-semibold tracking-wide text-white"
          style={{ background: c }}
        >
          {t(frame.label)}
        </span>
        {frame.note && (
          <span
            className="bg-titlebar text-sidebar-foreground/60 truncate rounded-[7px] border px-2 py-0.5 text-[11px]"
            style={{ borderColor: `${c}55` }}
          >
            {t(frame.note)}
          </span>
        )}
      </div>
    </div>
  );
}

/** Must be a module-level constant: a new object per render makes RF remount every node */
const NODE_VIEWS = { swift: SwiftNodeView, frame: FrameNodeView };
