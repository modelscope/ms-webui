// Copyright (c) ModelScope Contributors. All rights reserved.

import { useEffect, useState } from 'react';
import { listRemoteLoras, listRemoteModels, type RemoteLora } from '@/api/catalog';

type Opts = { token?: string; base?: string };
const loadModels = (o: Opts) => listRemoteModels(o);
const loadLoras = (o: Opts) => listRemoteLoras(o);

/**
 * A listing of the remote twinkle-server (GET /api/remote-models or /api/remote-loras), read
 * through the server-side 1h cache. Loaded when enabled, again on credential/endpoint change,
 * then hourly to follow that cache; a failed refresh keeps the previous list.
 *
 * token: the session token sent in x-swift-api-key. '' or '***' sends no header - '***' is the
 * settings mask meaning a machine-side credential is stored and the server uses that one.
 */
function useRemoteListing<T>(
  enabled: boolean,
  opts: { token?: string | null; base?: string | null },
  load: (o: Opts) => Promise<T>,
): T | undefined {
  const token = opts.token && opts.token !== '***' ? opts.token : '';
  const base = (opts.base ?? '').trim();
  const [items, setItems] = useState<T>();
  useEffect(() => {
    if (!enabled) {
      setItems(undefined);
      return;
    }
    let alive = true;
    const run = () =>
      load({ token, base })
        .then((got) => {
          if (alive) setItems(got);
        })
        .catch(() => {
          /* Keeps the previous list */
        });
    void run();
    const timer = setInterval(run, 60 * 60 * 1000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [enabled, token, base, load]);
  return items;
}

/** Models the remote twinkle-server can train (the train page's model dropdown in expo mode, the canvas model node on a remote resource) */
export function useRemoteModels(enabled: boolean, opts: { token?: string | null; base?: string | null }): string[] {
  return useRemoteListing<string[]>(enabled, opts, loadModels) ?? [];
}

/** LoRA checkpoints of this user's remote training runs, with the server they live on: the train page's continue-from field, the chat page's LoRA picker, the model page's add-from-LoRA */
export function useRemoteLoras(enabled: boolean, opts: { token?: string | null; base?: string | null }): { baseUrl: string; loras: RemoteLora[] } {
  return useRemoteListing(enabled, opts, loadLoras) ?? { baseUrl: '', loras: [] };
}
