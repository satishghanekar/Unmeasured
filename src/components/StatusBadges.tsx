import { CircleCheck, FilePen, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Badge } from './ui/badge';
import type { AllergenReviewStatus, RecipeSummary } from '../data/types';

export function LifecycleBadge({ status }: { status: RecipeSummary['lifecycle_status'] }) {
  const { t } = useTranslation();
  if (status === 'published')
    return (
      <Badge tone="verified">
        <CircleCheck aria-hidden />
        {t('status.published')}
      </Badge>
    );
  return (
    <Badge tone="neutral">
      <FilePen aria-hidden />
      {t('status.draft')}
    </Badge>
  );
}

/** Allergen state is only ever what a human confirmed; never inferred (SPEC principle 5). */
export function AllergenBadge({ status }: { status: AllergenReviewStatus }) {
  const { t } = useTranslation();
  if (status === 'confirmed')
    return (
      <Badge tone="verified">
        <ShieldCheck aria-hidden />
        {t('status.allergensReviewed')}
      </Badge>
    );
  return (
    <Badge tone="pending">
      <ShieldAlert aria-hidden />
      {t('status.allergensPending')}
    </Badge>
  );
}
