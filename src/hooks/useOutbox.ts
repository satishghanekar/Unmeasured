import * as React from 'react';
import { getDb } from '../db/cache';
import { onOutboxChange } from '../db/outbox';

export interface PendingUploads {
  waiting: number;
  failed: number;
}

/** Live count of what is still only on this device. */
export function usePendingUploads(): PendingUploads {
  const [counts, setCounts] = React.useState<PendingUploads>({ waiting: 0, failed: 0 });
  React.useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const items = await getDb().upload_outbox.toArray();
        const failed = items.filter((i) => i.dead).length;
        if (alive) setCounts({ waiting: items.length - failed, failed });
      } catch {
        /* IndexedDB unavailable (private mode): nothing to show */
      }
    };
    void load();
    const unsub = onOutboxChange(() => void load());
    return () => {
      alive = false;
      unsub();
    };
  }, []);
  return counts;
}
