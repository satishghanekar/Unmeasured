import { ChefHat, HardDriveDownload } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useSession } from '../auth/session';
import { Page, PageHeader } from '../components/PageHeader';
import { Card } from '../components/ui/card';
import type { RecipeSummary } from '../data/types';
import { getDb } from '../db/cache';
import { offlineRecipeIds } from '../db/sync';
import type { RecipeDetail } from '../data/types';
import type { UiLang } from '../i18n';

/** The Cook tab: published recipes, with the ones saved on this device first. Works offline. */
export function CookIndexPage() {
  const { t, i18n } = useTranslation();
  const { repo, activeVault } = useSession();
  const [recipes, setRecipes] = React.useState<{ id: string; title: string; lang?: string; offline: boolean }[] | null>(null);

  React.useEffect(() => {
    let alive = true;
    void (async () => {
      const offline = await offlineRecipeIds().catch(() => new Set<string>());
      let list: RecipeSummary[] = [];
      try {
        if (activeVault) list = await repo.listRecipes(activeVault.id, i18n.language as UiLang);
      } catch {
        // Offline: fall back to what's saved on the device.
        const rows = await getDb().recipes.filter((r) => r.saved_for_offline).toArray().catch(() => []);
        if (alive) setRecipes(rows.map((r) => ({ id: r.id, title: (r.data as RecipeDetail).title, lang: (r.data as RecipeDetail).original_languages[0], offline: true })));
        return;
      }
      const items = list.filter((r) => r.lifecycle_status === 'published').map((r) => ({ id: r.id, title: r.title, lang: r.title_lang, offline: offline.has(r.id) }));
      items.sort((a, b) => Number(b.offline) - Number(a.offline));
      if (alive) setRecipes(items);
    })();
    return () => {
      alive = false;
    };
  }, [repo, activeVault, i18n.language]);

  return (
    <Page>
      <PageHeader title={t('cook.title')} description={t('cook.pick')} />
      {recipes === null ? (
        <p role="status" className="mt-6 text-muted-foreground">
          {t('common.loading')}
        </p>
      ) : recipes.length === 0 ? (
        <Card className="mt-8 flex flex-col items-center gap-4 p-8 text-center">
          <span className="flex size-20 items-center justify-center rounded-full bg-accent text-accent-foreground">
            <ChefHat className="size-9" aria-hidden />
          </span>
          <p className="max-w-md text-lg">{t('cook.empty')}</p>
          <Link to="/vault" className="font-semibold">
            {t('nav.vault')}
          </Link>
        </Card>
      ) : (
        <ul className="mt-6 flex flex-col gap-3">
          {recipes.map((r) => (
            <li key={r.id}>
              <Link to={`/recipes/${r.id}/cook`} className="flex min-h-14 items-center gap-3 rounded-xl bg-card p-4 text-foreground no-underline shadow-sm hover:bg-sunken">
                <ChefHat className="size-6 shrink-0 text-primary-strong" aria-hidden />
                <span className="flex-1 text-lg font-semibold" lang={r.lang}>
                  {r.title}
                </span>
                {r.offline && (
                  <span className="flex items-center gap-1 text-sm text-muted-foreground">
                    <HardDriveDownload className="size-4" aria-hidden />
                    {t('vault.savedOffline')}
                  </span>
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}
