// Copyright (c) ModelScope Contributors. All rights reserved.

import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Pencil, Plus, PowerOff, Trash2, Upload, Workflow as WorkflowIcon } from 'lucide-react';
import { toast } from 'sonner';
import { PageHeader } from '@/components/PageHeader';
import { Column } from '@/components/Column';
import { Hint } from '@/components/Hint';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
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
import { parse as parseYaml } from 'yaml';
import { createFlow, deleteFlow, listFlows, type FlowGraph, type FlowSummary } from '@/api/flows';
import { NODE_TYPES } from './nodeTypes';
import type { GraphNode, GraphEdge } from './nodeTypes';
import { releaseWorkflowSession } from '../../api/workflow';
import { PRESETS, clonePreset } from './presets';
import { useT, type MessageKey } from '@/i18n';

/** Workflow experiment list. Scaffolds are only initial state: 'new' shows a card picker (one per scaffold + blank), and clicking creates an editable, saveable experiment from that scaffold. Experiments persist in ~/.trainbench/flows.json and survive browser refreshes and dev server restarts. */
export function WorkflowListPage() {
  const { t } = useT();
  const navigate = useNavigate();
  const [flows, setFlows] = useState<FlowSummary[] | null>(null);
  const [picking, setPicking] = useState(false);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    let alive = true;
    listFlows()
      .then((rows) => { if (alive) setFlows(rows); })
      .catch((error) => { if (alive) { toast.error(String(error)); setFlows([]); } });
    return () => { alive = false; };
  }, []);

  /** Create a new experiment from a scaffold card (or blank) and enter the editor directly */
  const startFrom = async (presetKey: string) => {
    if (creating) return;
    setCreating(true);
    try {
      const preset = PRESETS.find((p) => p.key === presetKey);
      /* Scaffolds are already the current-version contract: the version stamp must be written into the persisted graph on creation, otherwise the editor would read it as 'missing version = v4' and route through the upgrade service, popping a conversion dialog for every new experiment. */
      const graph = preset
        ? (() => {
            const copy = clonePreset(preset);
            return { version: copy.version ?? 6, nodes: copy.nodes, edges: copy.edges, ...(copy.frames ? { frames: copy.frames } : {}) };
          })()
        : { version: 6, nodes: [], edges: [] };
      const id = await createFlow(graph, preset
        ? { name: t(preset.label), preset: presetKey }
        : {});
      navigate(`/workflow/${id}/edit`);
    } catch (error) {
      toast.error(String(error));
    } finally {
      setCreating(false);
      setPicking(false);
    }
  };

  /* Import end of the share flow (export is on the editor toolbar): parse the YAML project file, add a new record and jump to its editor — the load/upgrade/backfill chain takes over from there (old-version graphs pop the upgrade dialog). Canvas geometry / port sides / slots / loop frames are in full form, round-trip preserved. */
  const fileRef = useRef<HTMLInputElement>(null);
  const importYamlFile = async (file: File) => {
    let parsed: unknown;
    try {
      parsed = parseYaml(await file.text());
    } catch {
      toast.error(t('wf.importParseError'));
      return;
    }
    const obj = (typeof parsed === 'object' && parsed !== null ? parsed : {}) as Record<string, unknown>;
    if (!Array.isArray(obj.nodes) || obj.nodes.length === 0 || !Array.isArray(obj.edges)) {
      toast.error(t('wf.importBadFile'));
      return;
    }
    if (typeof obj.version === 'number' && obj.version > 6) {
      toast.error(t('wf.importNewerVersion', { v: String(obj.version) }));
      return;
    }
    const nodes = (obj.nodes as unknown[]).filter(
      (n): n is GraphNode => typeof n === 'object' && n !== null && typeof (n as GraphNode).type === 'string',
    );
    if (nodes.length !== obj.nodes.length || nodes.some((n) => !NODE_TYPES[n.type])) {
      const bad = nodes.filter((n) => !NODE_TYPES[n.type]).map((n) => n.type);
      toast.error(t('wf.importUnknownNode', { type: [...new Set(bad.length ? bad : ['?'])].join(', ') }));
      return;
    }
    const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : t('wf.importDefaultName');
    const version = typeof obj.version === 'number' && Number.isInteger(obj.version) ? obj.version : undefined;
    const graph: FlowGraph = {
      ...(version !== undefined ? { version } : {}),
      nodes: nodes.map((n) => ({ ...n, status: 'idle' as const })),
      edges: obj.edges as GraphEdge[],
      ...(Array.isArray(obj.frames) && obj.frames.length ? { frames: obj.frames } : {}),
      ...(obj.resource && typeof obj.resource === 'object' ? { resource: obj.resource as FlowGraph['resource'] } : {}),
    };
    try {
      const id = await createFlow(graph, { name, preset: '' });
      navigate(`/workflow/${id}/edit`);
      toast.success(t('wf.importedToast', { name }));
    } catch (error) {
      toast.error(String(error));
    }
  };

  const remove = async (id: string) => {
    try {
      await deleteFlow(id);
      setFlows((rows) => (rows ?? []).filter((f) => f.id !== id));
    } catch (error) {
      toast.error(String(error));
    }
  };

  const reload = () => {
    listFlows()
      .then((rows) => setFlows(rows))
      .catch((error) => toast.error(String(error)));
  };

  /* Release an experiment's resident session: terminate the data source, close the model and sampler, return GPU memory. Running experiments cannot be released directly (stop the run first), same semantics as the editor. */
  const release = async (flow: FlowSummary) => {
    if (!flow.session) return;
    try {
      await releaseWorkflowSession(flow.session.id);
      toast.success(t('wf.releasedToast'));
      reload();
    } catch (error) {
      toast.error(String(error));
    }
  };

  /** Session in flight (release not allowed; stop it from the editor first) */
  const inFlight = (state: string) =>
    ['queued', 'running', 'pausing', 'stopping', 'releasing'].includes(state);

  const presetLabelOf = (key: string): string => {
    const preset = PRESETS.find((p) => p.key === key);
    return preset ? t(preset.label) : '';
  };

  return (
    <div className="pb-10">
      <PageHeader
        title={t('nav.workflow')}
        desc={t('nav.workflow.desc')}
        extra={
          <div className="flex items-center gap-2">
            <Button onClick={() => setPicking(true)}>
              <Plus /> {t('wf.newFlow')}
            </Button>
            <Button variant="outline" onClick={() => fileRef.current?.click()}>
              <Upload /> {t('wf.importYaml')}
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept=".yaml,.yml,application/x-yaml,text/yaml"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void importYamlFile(f);
                e.target.value = '';
              }}
            />
          </div>
        }
      />

      <Column>
        {flows === null ? (
          <div className="text-muted-foreground px-1 py-8 text-center text-[13px]">{t('common.loading')}</div>
        ) : flows.length === 0 ? (
          <div className="text-muted-foreground flex flex-col items-center gap-2 px-1 py-10 text-center text-[13px]">
            <WorkflowIcon className="h-5 w-5 opacity-60" />
            {t('wf.flowsEmpty')}
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {flows.map((flow) => (
              <div key={flow.id} className="border-border bg-card flex flex-col gap-2 rounded-xl border p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-foreground flex items-center gap-1.5 truncate text-sm font-medium">
                      <span className="truncate">{flow.name}</span>
                      {flow.session && (
                        <Hint title={t(inFlight(flow.session.state) ? 'wf.flowRunning' : 'wf.flowOccupied')}>
                          <span
                            className={
                              'inline-flex size-1.5 shrink-0 rounded-full '
                              + (inFlight(flow.session.state) ? 'bg-emerald-500' : 'bg-amber-500')
                            }
                          />
                        </Hint>
                      )}
                    </div>
                    <div className="text-muted-foreground mt-0.5 text-[11px]">
                      {flow.preset ? t('wf.fromPreset', { name: presetLabelOf(flow.preset) }) : t('wf.fromBlank')}
                      <span className="mx-1">·</span>
                      {new Date(flow.updatedAt).toLocaleString()}
                    </div>
                  </div>
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0">
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>{t('wf.deleteFlowTitle')}</AlertDialogTitle>
                        <AlertDialogDescription>{t('wf.deleteFlowDesc', { name: flow.name })}</AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
                        <AlertDialogAction onClick={() => void remove(flow.id)}>{t('common.delete')}</AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>
                <div className="flex items-center gap-2">
                  <Button asChild variant="outline" size="sm" className="w-fit">
                    <Link to={`/workflow/${flow.id}/edit`}>
                      <Pencil className="h-3.5 w-3.5" /> {t('wf.openFlow')}
                    </Link>
                  </Button>
                  {flow.session && (
                    <Hint title={t(inFlight(flow.session.state) ? 'wf.flowReleaseBusy' : 'wf.flowOccupied')}>
                      <Button
                        variant="outline"
                        size="sm"
                        className="w-fit"
                        disabled={inFlight(flow.session.state)}
                        onClick={() => void release(flow)}
                      >
                        <PowerOff className="h-3.5 w-3.5" /> {t('wf.releaseFlow')}
                      </Button>
                    </Hint>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </Column>

      <Dialog open={picking} onOpenChange={setPicking}>
        <DialogContent className="max-h-[80vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t('wf.pickScaffoldTitle')}</DialogTitle>
            <DialogDescription>{t('wf.pickScaffoldDesc')}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2 sm:grid-cols-2">
            <button
              type="button"
              disabled={creating}
              onClick={() => void startFrom('')}
              className="border-border bg-secondary/50 hover:border-foreground/30 flex flex-col items-start gap-1 rounded-lg border p-3 text-left transition-colors disabled:opacity-50"
            >
              <span className="text-foreground text-[13px] font-medium">{t('wf.blankCard')}</span>
              <span className="text-muted-foreground text-[11.5px]">{t('wf.blankCardDesc')}</span>
            </button>
            {PRESETS.map((preset) => (
              <button
                key={preset.key}
                type="button"
                disabled={creating}
                onClick={() => void startFrom(preset.key)}
                className="border-border bg-secondary/50 hover:border-foreground/30 flex flex-col items-start gap-1 rounded-lg border p-3 text-left transition-colors disabled:opacity-50"
              >
                <span className="text-foreground text-[13px] font-medium">{t(preset.label as MessageKey)}</span>
                <span className="text-muted-foreground line-clamp-2 text-[11.5px]">{t(preset.desc as MessageKey)}</span>
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
