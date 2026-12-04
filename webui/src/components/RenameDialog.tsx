// Copyright (c) ModelScope Contributors. All rights reserved.

import { useState } from 'react';
import { toast } from 'sonner';
import { Input } from '@/components/ui/input';
import { useT } from '@/i18n';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

/** Target being renamed; the input's initial value prefers the UI-language form (trLabel), falling back to name (explicit user name) then label */
export interface RenameTarget {
  id: string;
  label: string;
  name?: string;
  /** Display-layer translated title (translation under the en UI): prefill follows the UI language */
  trLabel?: string;
}

/** Rename dialog shared by TaskListPage and TaskDetailShell. Controlled: closed when target is null; callers render it with key={target.id} so it remounts on target change and the input resets to the task's current name. The confirm button does not rely on Radix auto-close (preventDefault): on failure the dialog stays and the error goes to a toast. */
export function RenameDialog({
  target,
  onConfirm,
  onClose,
}: {
  target: RenameTarget;
  onConfirm: (id: string, name: string) => Promise<void>;
  onClose: () => void;
}) {
  const [value, setValue] = useState(target.trLabel ?? target.name ?? target.label);
  const { t } = useT();
  const [busy, setBusy] = useState(false);

  const confirm = async () => {
    const name = value.trim();
    if (!name) return;
    setBusy(true);
    try {
      await onConfirm(target.id, name);
      onClose();
    } catch (e) {
      toast.error(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog open>
      <AlertDialogContent onClick={(e) => e.stopPropagation()}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('rename.title')}</AlertDialogTitle>
          <AlertDialogDescription>{t('rename.hint')}</AlertDialogDescription>
        </AlertDialogHeader>
        <Input
          value={value}
          autoFocus
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            /* Enter during IME composition selects a candidate, not confirm */
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void confirm();
            }
          }}
        />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </AlertDialogCancel>
          <AlertDialogAction
            disabled={busy || !value.trim()}
            onClick={(e) => {
              /* Closing is controlled manually on confirm success; the dialog stays on failure */
              e.preventDefault();
              void confirm();
            }}
          >
            {t('common.save')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
