// Copyright (c) ModelScope Contributors. All rights reserved.

import { useRef, useState } from 'react';

/** Approval state machine (hook form), shared by immediate-execution tools. The resolver lives in a ref, not state: a Promise settle handle is not render data. If several columns (models) hit approval at once, the earlier pending one auto-resolves as rejected (one card only; queueing looks like a hang). approval is {title, reason, command?}, rendered by the caller. command is present only for shell approvals (command name decided by the server): the card then shows an "always allow this command in session" checkbox, and on allow + tick the command name goes into the caller's allowlist via onAlwaysAllow. Task-stop/form-submit approvals carry no command and offer no such checkbox (a human should approve every time). */
export interface ApprovalRequest {
  title: string;
  reason: string;
  command?: string;
}

export function useApproval(opts?: { onAlwaysAllow?: (command: string) => void }) {
  const [approval, setApproval] = useState<ApprovalRequest | null>(null);
  const [alwaysAllow, setAlwaysAllow] = useState(false);
  const approvalResolver = useRef<((ok: boolean) => void) | null>(null);

  const requestApproval = (title: string, reason: string, command?: string) =>
    new Promise<boolean>((resolve) => {
      approvalResolver.current?.(false);
      approvalResolver.current = resolve;
      setAlwaysAllow(false);
      setApproval({ title, reason, ...(command ? { command } : {}) });
    });

  const settleApproval = (ok: boolean) => {
    if (ok && alwaysAllow && approval?.command && opts?.onAlwaysAllow) {
      opts.onAlwaysAllow(approval.command);
    }
    approvalResolver.current?.(ok);
    approvalResolver.current = null;
    setApproval(null);
  };

  return { approval, alwaysAllow, setAlwaysAllow, requestApproval, settleApproval };
}
