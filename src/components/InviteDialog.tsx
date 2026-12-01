import { Check, Copy, MessageCircle, UserPlus } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '../auth/session';
import { MAX_SEATS, type Role } from '../auth/permissions';
import type { InviteLink } from '../data/types';
import { Turnstile } from './Turnstile';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from './ui/dialog';
import { Input } from './ui/input';
import { cn } from '../lib/utils';

type InviteRole = Exclude<Role, 'owner'>;

export function InviteDialog({ seatsUsed, onCreated }: { seatsUsed: number; onCreated?: () => void }) {
  const { t } = useTranslation();
  const { repo, activeVault } = useSession();
  const [open, setOpen] = React.useState(false);
  const [role, setRole] = React.useState<InviteRole>('contributor');
  const [token, setToken] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [link, setLink] = React.useState<InviteLink | null>(null);
  const [copied, setCopied] = React.useState(false);
  const full = seatsUsed >= MAX_SEATS;

  const reset = () => {
    setLink(null);
    setError(null);
    setCopied(false);
    setToken(null);
  };

  async function create() {
    if (!activeVault || !token) return;
    setBusy(true);
    setError(null);
    try {
      setLink(await repo.createInvite(activeVault.id, role, token));
      onCreated?.();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
    } catch {
      /* clipboard blocked: the field is selectable */
    }
  }

  const whatsapp = link ? `https://wa.me/?text=${encodeURIComponent(t('invite.whatsappText', { url: link.url }))}` : '#';

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) reset();
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" disabled={full}>
          <UserPlus aria-hidden />
          {t('vault.invite')}
        </Button>
      </DialogTrigger>
      <DialogContent closeLabel={t('common.close')}>
        <DialogTitle>{t('invite.title')}</DialogTitle>
        <DialogDescription>{t('invite.body', { max: MAX_SEATS })}</DialogDescription>

        {link ? (
          <div className="mt-6 flex flex-col gap-4">
            <p className="font-semibold text-verified" role="status">
              {t('invite.linkReady')}
            </p>
            <label className="flex flex-col gap-2">
              <span className="text-sm font-semibold">{t('invite.linkLabel')}</span>
              <Input readOnly value={link.url} onFocus={(e) => e.currentTarget.select()} />
            </label>
            <div className="flex flex-wrap gap-2">
              <Button onClick={copy} variant="secondary">
                {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
                <span aria-live="polite">{copied ? t('invite.copied') : t('invite.copy')}</span>
              </Button>
              <Button asChild>
                <a href={whatsapp} target="_blank" rel="noreferrer" className="text-primary-foreground no-underline">
                  <MessageCircle aria-hidden />
                  {t('invite.shareWhatsApp')}
                </a>
              </Button>
            </div>
          </div>
        ) : (
          <div className="mt-6 flex flex-col gap-5">
            <fieldset>
              <legend className="mb-2 font-semibold">{t('invite.roleLabel')}</legend>
              <div className="flex flex-col gap-2">
                {(['contributor', 'learner'] as const).map((r) => (
                  <label
                    key={r}
                    className={cn(
                      'flex min-h-14 cursor-pointer items-start gap-3 rounded-lg border-2 p-3',
                      role === r ? 'border-primary-strong bg-accent' : 'border-input bg-card',
                    )}
                  >
                    <input type="radio" name="invite-role" value={r} checked={role === r} onChange={() => setRole(r)} className="mt-1 size-5 accent-[var(--terracotta-dark)]" />
                    <span>
                      <span className="block font-semibold">{t(`roles.${r}`)}</span>
                      <span className="block text-sm text-muted-foreground">{t(`roles.${r}Desc`)}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            <Turnstile action="invite_create" onToken={setToken} />
            {error && (
              <p role="alert" className="rounded-lg bg-danger-tint px-4 py-3 text-danger">
                {error}
              </p>
            )}
            {full && <p className="text-muted-foreground">{t('invite.seatsFull', { max: MAX_SEATS })}</p>}
            <Button size="lg" onClick={create} disabled={busy || !token || full}>
              {busy ? t('invite.creating') : t('invite.create')}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
