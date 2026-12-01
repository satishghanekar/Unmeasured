import { HardDriveDownload, LoaderCircle, Mic, Search, TriangleAlert, Users } from 'lucide-react';
import * as React from 'react';
import { UploadsStatus } from '../components/UploadsStatus';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { MAX_SEATS } from '../auth/permissions';
import { useSession } from '../auth/session';
import { InviteDialog } from '../components/InviteDialog';
import { Page, PageHeader } from '../components/PageHeader';
import { AllergenBadge, LifecycleBadge } from '../components/StatusBadges';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { Input } from '../components/ui/input';
import type { AiJob, Member, RecipeSummary } from '../data/types';
import { offlineRecipeIds } from '../db/sync';
import { expandSearchTerms } from '../i18n/glossary';
import type { UiLang } from '../i18n';
import { cn } from '../lib/utils';

const FILTERS = ['all', 'published', 'drafts', 'allergensReviewed', 'needsReview', 'vegetarian'] as const;
type Filter = (typeof FILTERS)[number];

export function matchesFilter(r: RecipeSummary, f: Filter): boolean {
  switch (f) {
    case 'all':
      return true;
    case 'published':
      return r.lifecycle_status === 'published';
    case 'drafts':
      return r.lifecycle_status === 'draft';
    case 'allergensReviewed':
      return r.allergen_review_status === 'confirmed';
    case 'needsReview':
      return r.allergen_review_status !== 'confirmed';
    case 'vegetarian':
      return r.dietary_tags.includes('vegetarian');
  }
}

/** Title, cook and tags; glossary-expanded so "halad" finds "haldi" (SPEC §3 search). */
export function matchesQuery(r: RecipeSummary, query: string): boolean {
  const terms = expandSearchTerms(query);
  if (terms.length === 0) return true;
  const hay = [r.title, r.title_translated ?? '', r.cook_name ?? '', ...r.dietary_tags].join(' ').normalize('NFC').toLocaleLowerCase();
  return terms.some((t) => hay.includes(t));
}

function useVaultData() {
  const { repo, activeVault } = useSession();
  const { i18n } = useTranslation();
  const lang = i18n.language as UiLang;
  const [recipes, setRecipes] = React.useState<RecipeSummary[] | null>(null);
  const [jobs, setJobs] = React.useState<AiJob[]>([]);
  const [members, setMembers] = React.useState<Member[]>([]);
  const [seats, setSeats] = React.useState(0);
  const [offline, setOffline] = React.useState<Set<string>>(new Set());
  const [error, setError] = React.useState(false);

  const vaultId = activeVault?.id;
  const load = React.useCallback(async () => {
    if (!vaultId) return;
    setError(false);
    try {
      const [r, j, m, s] = await Promise.all([repo.listRecipes(vaultId, lang), repo.listActiveJobs(vaultId), repo.listMembers(vaultId), repo.seatsUsed(vaultId)]);
      setRecipes(r);
      setJobs(j);
      setMembers(m);
      setSeats(s);
    } catch {
      setError(true);
      setRecipes((prev) => prev ?? []);
    }
    offlineRecipeIds()
      .then(setOffline)
      .catch(() => {});
  }, [repo, vaultId, lang]);

  React.useEffect(() => {
    void load();
  }, [load]);

  // Realtime ai_jobs: refresh the job list (and recipes, when one finishes).
  React.useEffect(() => {
    if (!vaultId) return;
    return repo.subscribeJobs(vaultId, () => void load());
  }, [repo, vaultId, load]);

  return { recipes, jobs, members, seats, offline, error, reload: load };
}

export function VaultPage() {
  const { t } = useTranslation();
  const session = useSession();
  const { recipes, jobs, members, seats, offline, error, reload } = useVaultData();
  const [query, setQuery] = React.useState('');
  const [filter, setFilter] = React.useState<Filter>('all');

  const visible = React.useMemo(
    () => (recipes ?? []).filter((r) => matchesFilter(r, filter) && matchesQuery(r, query)),
    [recipes, filter, query],
  );
  const canCapture = session.can('recipe.capture');

  return (
    <Page wide>
      <PageHeader
        title={t('vault.title')}
        description={
          session.activeVault && (
            <span>
              {session.activeVault.name} · {t('vault.seats', { used: seats, max: MAX_SEATS })}
            </span>
          )
        }
        actions={
          canCapture && (
            <Button asChild size="lg">
              <Link to="/capture" className="text-primary-foreground no-underline">
                <Mic aria-hidden />
                {t('vault.captureCta')}
              </Link>
            </Button>
          )
        }
      />

      <div className="mt-8 grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <section aria-labelledby="recipes-heading" className="min-w-0">
          <h2 id="recipes-heading" className="sr-only">
            {t('vault.title')}
          </h2>

          <div className="flex flex-col gap-4">
            <div className="relative">
              <label htmlFor="vault-search" className="sr-only">
                {t('vault.searchLabel')}
              </label>
              <Search className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input
                id="vault-search"
                type="search"
                inputMode="search"
                autoComplete="off"
                placeholder={t('vault.searchPlaceholder')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="pl-12"
              />
            </div>

            <div role="radiogroup" aria-label={t('vault.filtersLabel')} className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0">
              {FILTERS.map((f) => (
                <button
                  key={f}
                  type="button"
                  role="radio"
                  aria-checked={filter === f}
                  onClick={() => setFilter(f)}
                  className={cn(
                    'min-h-12 shrink-0 rounded-full border-2 px-4 text-sm font-semibold transition-colors',
                    filter === f ? 'border-primary-strong bg-accent text-accent-foreground' : 'border-input bg-card text-foreground hover:bg-sunken',
                  )}
                >
                  {t(`vault.filter.${f}`)}
                </button>
              ))}
            </div>

            {recipes && recipes.length > 0 && (
              <p className="text-sm text-muted-foreground" aria-live="polite">
                {t('vault.results', { count: visible.length })}
              </p>
            )}
          </div>

          {error && (
            <div role="alert" className="mt-4 flex flex-wrap items-center gap-3 rounded-lg bg-danger-tint p-4 text-danger">
              <TriangleAlert className="size-5" aria-hidden />
              <span className="flex-1">{t('common.error')}</span>
              <Button variant="outline" size="sm" onClick={() => void reload()}>
                {t('common.retry')}
              </Button>
            </div>
          )}

          {recipes === null ? (
            <p className="mt-8 text-muted-foreground" role="status">
              {t('common.loading')}
            </p>
          ) : recipes.length === 0 ? (
            <EmptyVault canCapture={canCapture} />
          ) : visible.length === 0 ? (
            <p className="mt-8 rounded-xl border border-dashed border-border-strong p-8 text-center text-muted-foreground">{t('vault.noResults')}</p>
          ) : (
            <ul className="mt-4 grid gap-4 sm:grid-cols-2">
              {visible.map((r) => (
                <li key={r.id}>
                  <RecipeCard recipe={r} offline={offline.has(r.id)} />
                </li>
              ))}
            </ul>
          )}
        </section>

        <aside className="flex flex-col gap-6" aria-label={t('vault.household')}>
          <UploadsStatus />
          {jobs.length > 0 && <JobsPanel jobs={jobs} />}
          <HouseholdPanel members={members} seatsUsed={seats} onInvited={() => void reload()} />
        </aside>
      </div>
    </Page>
  );
}

function RecipeCard({ recipe: r, offline }: { recipe: RecipeSummary; offline: boolean }) {
  const { t, i18n } = useTranslation();
  return (
    <Card className="group relative flex h-full flex-col gap-3 p-5 transition-shadow focus-within:shadow-md hover:shadow-md">
      <div className="min-w-0">
        <h3 className="text-2xl font-semibold leading-snug">
          {/* The whole card is clickable via the stretched link; the title stays the accessible name. */}
          <Link to={`/recipes/${r.id}`} className="text-foreground no-underline after:absolute after:inset-0 after:rounded-xl after:content-[''] focus-visible:outline-none">
            <span lang={r.title_lang}>{r.title}</span>
          </Link>
        </h3>
        {r.title_translated && (
          <p lang={i18n.language} className="mt-0.5 text-muted-foreground">
            {r.title_translated}
          </p>
        )}
        {r.cook_name && <p className="mt-1 text-sm font-semibold text-primary-strong">{t('vault.from', { name: r.cook_name })}</p>}
      </div>
      <div className="mt-auto flex flex-wrap gap-2">
        <LifecycleBadge status={r.lifecycle_status} />
        <AllergenBadge status={r.allergen_review_status} />
        {offline && (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-sunken px-2.5 py-1 text-sm font-semibold text-muted-foreground">
            <HardDriveDownload className="size-4" aria-hidden />
            {t('vault.savedOffline')}
          </span>
        )}
      </div>
    </Card>
  );
}

function JobsPanel({ jobs }: { jobs: AiJob[] }) {
  const { t } = useTranslation();
  return (
    <Card className="p-5">
      <h2 className="text-lg font-semibold">{t('vault.inProgress')}</h2>
      {/* Announces job status transitions only. Background chunk saves never touch this region (SPEC §3). */}
      <ul className="mt-3 flex flex-col gap-3" aria-live="polite">
        {jobs.map((j) => (
          <li key={j.id} className="flex items-start gap-3">
            {j.status === 'failed' ? (
              <TriangleAlert className="mt-0.5 size-5 shrink-0 text-danger" aria-hidden />
            ) : (
              <LoaderCircle className="mt-0.5 size-5 shrink-0 text-primary-strong motion-safe:animate-spin" aria-hidden />
            )}
            <span className="min-w-0">
              {j.recipe_title && <span className="block truncate font-semibold">{j.recipe_title}</span>}
              <span className={cn('block text-sm', j.status === 'failed' ? 'text-danger' : 'text-muted-foreground')}>{t(`job.${j.status}`)}</span>
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function HouseholdPanel({ members, seatsUsed, onInvited }: { members: Member[]; seatsUsed: number; onInvited: () => void }) {
  const { t } = useTranslation();
  const session = useSession();
  return (
    <Card className="p-5">
      <div className="flex items-center gap-2">
        <Users className="size-5 text-primary-strong" aria-hidden />
        <h2 className="text-lg font-semibold">{t('vault.household')}</h2>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">{t('vault.seats', { used: seatsUsed, max: MAX_SEATS })}</p>
      <ul className="mt-4 flex flex-col gap-3">
        {members.map((m) => {
          const name = m.display_name ?? m.email ?? '—';
          return (
            <li key={m.user_id} className="flex items-center gap-3">
              <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-full bg-accent font-display text-lg font-semibold text-accent-foreground">
                {name.slice(0, 1).toUpperCase()}
              </span>
              <span className="min-w-0">
                <span className="block truncate font-semibold">
                  {name}
                  {m.user_id === session.userId && <span className="font-normal text-muted-foreground"> ({t('settings.you')})</span>}
                </span>
                <span className="block text-sm text-muted-foreground">{t(`roles.${m.role}`)}</span>
              </span>
            </li>
          );
        })}
      </ul>
      {session.can('household.invite') && (
        <div className="mt-5">
          <InviteDialog seatsUsed={seatsUsed} onCreated={onInvited} />
        </div>
      )}
    </Card>
  );
}

function EmptyVault({ canCapture }: { canCapture: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="mt-8 rounded-xl border border-dashed border-border-strong bg-card p-8 text-center">
      <h3 className="text-2xl font-semibold">{t('vault.emptyTitle')}</h3>
      <p className="mx-auto mt-2 max-w-md text-muted-foreground">{canCapture ? t('vault.emptyBody') : t('vault.emptyLearner')}</p>
      {canCapture && (
        <Button asChild size="lg" className="mt-6">
          <Link to="/capture" className="text-primary-foreground no-underline">
            <Mic aria-hidden />
            {t('vault.captureCta')}
          </Link>
        </Button>
      )}
    </div>
  );
}
