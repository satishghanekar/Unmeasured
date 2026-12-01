import { ChefHat, Lock, Mic } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { useSession } from '../auth/session';
import { Page, PageHeader } from '../components/PageHeader';
import { Card } from '../components/ui/card';

/** Capture Studio arrives in Phase 2. Route exists now so navigation and role gating are real. */
export function CapturePage() {
  const { t } = useTranslation();
  const session = useSession();
  const allowed = session.can('recipe.capture');
  return (
    <Page>
      <PageHeader title={t('capture.title')} />
      <Card className="mt-8 flex flex-col items-center gap-4 p-8 text-center">
        <span className="flex size-20 items-center justify-center rounded-full bg-accent text-accent-foreground">
          {allowed ? <Mic className="size-9" aria-hidden /> : <Lock className="size-9" aria-hidden />}
        </span>
        <p className="max-w-md text-lg">{allowed ? t('capture.soon') : t('capture.learnerBlocked')}</p>
      </Card>
    </Page>
  );
}

export function CookPage() {
  const { t } = useTranslation();
  return (
    <Page>
      <PageHeader title={t('cook.title')} />
      <Card className="mt-8 flex flex-col items-center gap-4 p-8 text-center">
        <span className="flex size-20 items-center justify-center rounded-full bg-accent text-accent-foreground">
          <ChefHat className="size-9" aria-hidden />
        </span>
        <p className="max-w-md text-lg">{t('cook.empty')}</p>
        <Link to="/vault" className="font-semibold">
          {t('nav.vault')}
        </Link>
      </Card>
    </Page>
  );
}

export function RecipePage() {
  const { t } = useTranslation();
  const { id } = useParams();
  return (
    <Page>
      <PageHeader title={t('app.name')} />
      <p className="mt-6 text-muted-foreground" data-recipe-id={id}>
        {t('recipe.placeholder')}
      </p>
      <Link to="/vault" className="mt-4 inline-block font-semibold">
        ← {t('nav.vault')}
      </Link>
    </Page>
  );
}
