/**
 * Settings sections for Phase 4: Download everything, Transfer ownership, Delete account.
 * DoD: an owner of a shared vault cannot delete their account until they transfer the
 * vault or explicitly confirm its deletion (14-day grace period, enforced by the RPC).
 */
import { Download } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '../auth/session';
import type { AccountDeletionResult, Member } from '../data/types';
import { downloadBlob, exportVault, type ExportProgress } from '../services/exportVault';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';

export function ExportSection() {
  const { t } = useTranslation();
  const { repo, activeVault } = useSession();
  const [progress, setProgress] = React.useState<ExportProgress | null>(null);
  const [msg, setMsg] = React.useState('');
  const busy = progress !== null && progress.phase !== 'done';
  return (
    <div className="flex flex-col gap-3">
      <p className="text-muted-foreground">{t('export.help')}</p>
      <Button
        className="self-start"
        disabled={busy || !activeVault}
        onClick={async () => {
          if (!activeVault) return;
          setMsg('');
          setProgress({ phase: 'recipes', done: 0, total: 0 });
          try {
            const r = await exportVault(repo, activeVault, setProgress);
            downloadBlob(r.blob, r.filename);
            setMsg(r.missingMedia.length ? t('export.doneMissing', { count: r.missingMedia.length }) : t('export.done', { recipes: r.recipes, files: r.mediaFiles }));
          } catch {
            setMsg(t('common.error'));
          }
          setProgress((p) => (p ? { ...p, phase: 'done' } : p));
        }}
      >
        <Download aria-hidden />
        {busy ? t('export.working') : t('export.button')}
      </Button>
      {busy && progress && progress.total > 0 && (
        <p className="text-sm text-muted-foreground" aria-hidden>
          {t(`export.${progress.phase}`, { done: progress.done, total: progress.total })}
        </p>
      )}
      <p role="status" className="text-sm" data-testid="export-status">
        {msg}
      </p>
    </div>
  );
}

export function TransferSection({ members, onDone }: { members: Member[]; onDone: () => void }) {
  const { t } = useTranslation();
  const { repo, activeVault, userId } = useSession();
  const candidates = members.filter((m) => m.user_id !== userId);
  const [to, setTo] = React.useState('');
  const [sure, setSure] = React.useState(false);
  const [msg, setMsg] = React.useState('');
  if (candidates.length === 0) return <p className="text-muted-foreground">{t('transfer.nobody')}</p>;
  const name = (m: Member) => m.display_name ?? m.email ?? t('settings.members');
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!activeVault || !to || !sure) return;
        try {
          await repo.transferOwnership(activeVault.id, to);
          setMsg(t('transfer.done', { name: name(candidates.find((m) => m.user_id === to)!) }));
          setSure(false);
          onDone();
        } catch {
          setMsg(t('common.error'));
        }
      }}
    >
      <p className="text-muted-foreground">{t('transfer.help')}</p>
      <Label htmlFor="transfer-to">{t('transfer.to')}</Label>
      <select id="transfer-to" className="min-h-12 rounded-lg border-2 border-input bg-card px-3" value={to} onChange={(e) => setTo(e.target.value)}>
        <option value="">{t('transfer.choose')}</option>
        {candidates.map((m) => (
          <option key={m.user_id} value={m.user_id}>
            {name(m)}
          </option>
        ))}
      </select>
      <label className="flex cursor-pointer items-start gap-3">
        <input type="checkbox" className="mt-1 size-5 accent-[var(--primary)]" checked={sure} onChange={(e) => setSure(e.target.checked)} />
        {t('transfer.confirm')}
      </label>
      <Button type="submit" className="self-start" disabled={!to || !sure}>
        {t('transfer.button')}
      </Button>
      <p role="status" className="text-sm">
        {msg}
      </p>
    </form>
  );
}

export function DeleteAccountSection() {
  const { t } = useTranslation();
  const { repo } = useSession();
  const [result, setResult] = React.useState<AccountDeletionResult | null>(null);
  const [typed, setTyped] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const ask = async (confirm: boolean) => {
    setBusy(true);
    try {
      setResult(await repo.requestAccountDeletion(confirm));
    } finally {
      setBusy(false);
    }
  };

  if (result?.ok) {
    return (
      <p role="status" className="font-semibold">
        {t('deletion.scheduled', { date: new Date(result.vault_deletion_scheduled_for).toLocaleDateString() })}
      </p>
    );
  }
  if (result && !result.ok) {
    const names = result.vaults.map((v) => v.name);
    const matches = typed.trim() === names[0];
    return (
      <div className="flex flex-col gap-3" role="group" aria-labelledby="deletion-blocked">
        <p id="deletion-blocked" role="alert" className="font-semibold text-destructive">
          {t('deletion.blocked', { vaults: names.join(', ') })}
        </p>
        <p>{t('deletion.options')}</p>
        <Label htmlFor="confirm-vault-name">{t('deletion.typeName', { name: names[0] })}</Label>
        <Input id="confirm-vault-name" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
        <Button variant="destructive" className="self-start" disabled={!matches || busy} onClick={() => void ask(true)}>
          {t('deletion.confirmDelete')}
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="text-muted-foreground">{t('deletion.help')}</p>
      <Button variant="destructive" className="self-start" disabled={busy} onClick={() => void ask(false)}>
        {t('deletion.button')}
      </Button>
    </div>
  );
}
