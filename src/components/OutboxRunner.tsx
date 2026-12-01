import * as React from 'react';
import { useSession } from '../auth/session';
import { createSyncApi } from '../data/syncApi';
import { startOutboxWorker } from '../db/outbox';
import { createDemoSyncApi } from '../demo/demoRepo';
import { getSupabase } from '../lib/supabase';

/** Keeps queued uploads draining while someone is signed in. Renders nothing. */
export function OutboxRunner() {
  const { status, demo } = useSession();
  React.useEffect(() => {
    if (status !== 'signed_in') return;
    const sb = getSupabase();
    const api = demo || !sb ? createDemoSyncApi() : createSyncApi(sb);
    return startOutboxWorker(api);
  }, [status, demo]);
  return null;
}
