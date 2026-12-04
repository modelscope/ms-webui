// Copyright (c) ModelScope Contributors. All rights reserved.

import { ShieldAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { useT } from '@/i18n';

/** Approval card for a suspended engine turn (the pending side of approvals.json): the decision entry for server-side tools (submit_form / flow_control / stop_task, etc.) - the decision is POSTed and the engine resumes the turn within 1s. A rejection text is fed back as the tool result so the model can take another route. A present command means a shell approval, with an extra 'always allow this kind of command in this session' checkbox. Shared by page assistant panels (config/task pages) and the orchestrator AI panel. */
export function EngineApprovalCard({
  approval,
  onResolve,
  checked,
  onCheck,
}: {
  approval: { id: string; title: string; reason: string; command?: string };
  /** Decision callback (approve with always-allow adds the command to the engine whitelist) */
  onResolve: (id: string, approve: boolean, allowCommand: boolean) => void;
  /** Controlled value of the 'always allow' checkbox (not rendered without command) */
  checked?: boolean;
  onCheck?: (v: boolean) => void;
}) {
  const { t } = useT();
  return (
    <div className="border-state-failed/50 bg-card m-3 mt-0 rounded-xl border p-3.5">
      <div className="text-foreground flex items-center gap-1.5 text-[13px] font-medium">
        <ShieldAlert size={14} className="text-state-failed flex-none" />
        {t('approval.title')}
      </div>
      <pre className="bg-muted mt-2 max-h-32 overflow-auto rounded-lg p-2.5 font-mono text-xs whitespace-pre-wrap break-all">
        {approval.title}
      </pre>
      <div className="text-muted-foreground mt-1.5 text-xs whitespace-pre-line">{approval.reason}</div>
      {approval.command && (
        <label className="text-muted-foreground mt-2 flex w-fit cursor-pointer items-center gap-1.5 text-xs">
          <Checkbox checked={checked === true} onCheckedChange={(v) => onCheck?.(v === true)} />
          {t('approval.alwaysAllow', { command: approval.command })}
        </label>
      )}
      <div className="mt-2.5 flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={() => onResolve(approval.id, false, false)}>
          {t('approval.deny')}
        </Button>
        <Button size="sm" onClick={() => onResolve(approval.id, true, approval.command ? checked === true : false)}>
          {t('approval.allow')}
        </Button>
      </div>
    </div>
  );
}
