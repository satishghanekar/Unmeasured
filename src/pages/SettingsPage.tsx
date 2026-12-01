import { Eye } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { ROLES, type Role } from '../auth/permissions';
import { useSession } from '../auth/session';
import { LanguageSwitcher } from '../components/LanguageSwitcher';
import { Page, PageHeader } from '../components/PageHeader';
import { SignOutDialog } from '../components/SignOutDialog';
import { DeleteAccountSection, ExportSection, TransferSection } from '../components/AccountSafety';
import { Card } from '../components/ui/card';
import type { Member } from '../data/types';
import { cn } from '../lib/utils';

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id}>
      <Card className="p-5 md:p-6">
        <h2 id={id} className="text-xl font-semibold">
          {title}
        </h2>
        <div className="mt-4">{children}</div>
      </Card>
    </section>
  );
}

export function SettingsPage() {
  const { t } = useTranslation();
  const session = useSession();
  const [members, setMembers] = React.useState<Member[]>([]);
  const vaultId = session.activeVault?.id;

  const load = React.useCallback(async () => {
    if (vaultId) setMembers(await session.repo.listMembers(vaultId));
  }, [session.repo, vaultId]);
  React.useEffect(() => {
    void load();
  }, [load, session.role]);

  const canManage = session.can('household.manageRoles');

  async function changeRole(m: Member, role: Role) {
    if (!vaultId) return;
    try {
      await session.repo.setMemberRole(vaultId, m.user_id, role);
    } finally {
      await load(); // the database has the final say (e.g. the primary owner can't be demoted)
    }
  }

  return (
    <Page>
      <PageHeader title={t('settings.title')} />
      <div className="mt-8 flex flex-col gap-6">
        {session.previewAsRole && (
          <Section id="preview-heading" title={t('settings.previewAs')}>
            <p className="mb-3 text-sm text-muted-foreground">{t('settings.previewHelp')}</p>
            <div role="radiogroup" aria-labelledby="preview-heading" className="grid gap-2 sm:grid-cols-3">
              {ROLES.map((r) => (
                <button
                  key={r}
                  type="button"
                  role="radio"
                  aria-checked={session.role === r}
                  onClick={() => session.previewAsRole?.(r)}
                  className={cn(
                    'flex min-h-14 items-center gap-2 rounded-lg border-2 px-4 text-left font-semibold',
                    session.role === r ? 'border-primary-strong bg-accent text-accent-foreground' : 'border-input bg-card hover:bg-sunken',
                  )}
                >
                  <Eye className="size-5 shrink-0" aria-hidden />
                  {t(`roles.${r}`)}
                </button>
              ))}
            </div>
          </Section>
        )}

        <Section id="lang-heading" title={t('settings.language')}>
          <p className="mb-3 text-sm text-muted-foreground">{t('settings.languageHelp')}</p>
          <LanguageSwitcher labelledBy="lang-heading" />
        </Section>

        <Section id="members-heading" title={t('settings.members')}>
          <ul className="flex flex-col divide-y divide-border">
            {members.map((m) => {
              const name = m.display_name ?? m.email ?? '—';
              const isSelf = m.user_id === session.userId;
              const selectId = `role-${m.user_id}`;
              return (
                <li key={m.user_id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <span className="min-w-0">
                    <span className="block font-semibold">
                      {name}
                      {isSelf && <span className="font-normal text-muted-foreground"> ({t('settings.you')})</span>}
                    </span>
                    <span className="block text-sm text-muted-foreground">{t(`roles.${m.role}Desc`)}</span>
                  </span>
                  {canManage && !isSelf ? (
                    <>
                      <label htmlFor={selectId} className="sr-only">
                        {t('settings.roleFor', { name })}
                      </label>
                      <select
                        id={selectId}
                        value={m.role}
                        onChange={(e) => void changeRole(m, e.target.value as Role)}
                        className="min-h-12 rounded-lg border-2 border-input bg-card px-3 font-semibold"
                      >
                        {ROLES.map((r) => (
                          <option key={r} value={r}>
                            {t(`roles.${r}`)}
                          </option>
                        ))}
                      </select>
                    </>
                  ) : (
                    <span className="rounded-full bg-sunken px-3 py-1 text-sm font-semibold">{t(`roles.${m.role}`)}</span>
                  )}
                </li>
              );
            })}
          </ul>
        </Section>

        <Section id="soon-heading" title={t('settings.comingSoon')}>
          <ul className="flex flex-col gap-2 text-muted-foreground">
            {(session.can('household.allergyProfile') ? ['allergyProfile', 'utensils', 'privacy'] : ['utensils']).map((k) => (
              <li key={k}>{t(`settings.${k}`)}</li>
            ))}
          </ul>
        </Section>

        {session.can('vault.export') && (
          <Section id="export-heading" title={t('settings.export')}>
            <ExportSection />
          </Section>
        )}

        {session.can('vault.deleteOrTransfer') && (
          <Section id="transfer-heading" title={t('transfer.title')}>
            <TransferSection members={members} onDone={() => void load()} />
          </Section>
        )}

        <Section id="account-heading" title={t('settings.account')}>
          {session.email && <p className="mb-4 text-muted-foreground">{t('auth.signedInAs', { email: session.email })}</p>}
          <SignOutDialog />
        </Section>

        <Section id="deletion-heading" title={t('settings.deletion')}>
          <DeleteAccountSection />
        </Section>
      </div>
    </Page>
  );
}
