import { CircleCheck, CircleDashed, CircleHelp } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Provenance } from '../schemas/draft';
import { Badge } from './ui/badge';

/** Where a value came from and whether a person has checked it. Icon + text, never colour alone. */
export function ProvenanceBadge({ p, field }: { p: Provenance; field: string }) {
  const { t } = useTranslation();
  const source = t(`review.source.${p.source}`);
  const resolution = t(`review.resolution.${p.resolution}`);
  const Icon = p.resolution === 'verified' ? CircleCheck : p.resolution === 'accepted_unknown' ? CircleHelp : CircleDashed;
  return (
    <Badge
      tone={p.resolution === 'verified' ? 'verified' : p.resolution === 'pending' ? 'pending' : 'neutral'}
      title={t('review.provenanceFor', { field: t(`review.field.${field}`), source, resolution })}
      className="text-xs"
    >
      <Icon aria-hidden />
      <span className="sr-only">{t(`review.field.${field}`)}: </span>
      {source} · {resolution}
    </Badge>
  );
}
