/**
 * Sign-out with the shared-iPad guard (SPEC §6.2). If recordings are still only on
 * this device, explain it and default to staying signed in; discarding needs an
 * explicit second confirmation.
 */
import { LogOut, TriangleAlert } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '../auth/session';
import type { PendingUploads } from '../db/signOut';
import { countPendingUploads } from '../db/signOut';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from './ui/dialog';

export function SignOutDialog() {
  const { t } = useTranslation();
  const { signOut } = useSession();
  const [open, setOpen] = React.useState(false);
  const [pending, setPending] = React.useState<PendingUploads | null>(null);
  const [ack, setAck] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  async function onOpenChange(o: boolean) {
    setOpen(o);
    setAck(false);
    if (o) {
      const p = await countPendingUploads();
      setPending(p.total > 0 ? p : null);
    }
  }

  async function run(discardUnsynced: boolean) {
    setBusy(true);
    try {
      const r = await signOut({ discardUnsynced });
      if (r.status === 'blocked') setPending(r.pending);
      else setOpen(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => void onOpenChange(o)}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <LogOut aria-hidden />
          {t('auth.signOut')}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={t('common.close')} role={pending ? 'alertdialog' : 'dialog'}>
        {pending ? (
          <>
            <DialogTitle className="flex items-start gap-2">
              <TriangleAlert className="mt-1 size-6 shrink-0 text-pending" aria-hidden />
              {t('signOut.blockedTitle')}
            </DialogTitle>
            <DialogDescription>{t('signOut.blockedBody', { count: Math.max(pending.recordings, 1) })}</DialogDescription>
            <div className="mt-6 flex flex-col gap-3">
              <Button size="lg" onClick={() => setOpen(false)} autoFocus>
                {t('signOut.stay')}
              </Button>
              <label className="flex min-h-12 items-start gap-3 rounded-lg bg-danger-tint p-3 text-danger">
                <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-1 size-5 accent-[var(--danger)]" />
                <span className="font-medium">{t('signOut.discardConfirm')}</span>
              </label>
              <Button variant="destructive" disabled={!ack || busy} onClick={() => void run(true)}>
                {t('signOut.discard')}
              </Button>
            </div>
          </>
        ) : (
          <>
            <DialogTitle>{t('signOut.confirmTitle')}</DialogTitle>
            <DialogDescription>{t('signOut.confirmBody')}</DialogDescription>
            <div className="mt-6 flex flex-col gap-3 sm:flex-row-reverse">
              <Button size="lg" onClick={() => void run(false)} disabled={busy}>
                {t('signOut.confirm')}
              </Button>
              <Button size="lg" variant="ghost" onClick={() => setOpen(false)}>
                {t('common.cancel')}
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
