import { CloudUpload, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { usePendingUploads } from '../hooks/useOutbox';

/** "2 recordings waiting to upload". Quiet on purpose: no live region, it changes often. */
export function UploadsStatus({ className = '' }: { className?: string }) {
  const { t } = useTranslation();
  const { waiting, failed } = usePendingUploads();
  if (!waiting && !failed) return null;
  return (
    <div className={`flex flex-col gap-1 text-sm ${className}`} data-testid="uploads-status">
      {waiting > 0 && (
        <p className="flex items-center gap-2 text-muted-foreground">
          <CloudUpload className="size-4 shrink-0" aria-hidden />
          {t('uploads.waiting', { count: waiting })}
        </p>
      )}
      {failed > 0 && (
        <p className="flex items-center gap-2 text-destructive">
          <TriangleAlert className="size-4 shrink-0" aria-hidden />
          {t('uploads.failed', { count: failed })}
        </p>
      )}
    </div>
  );
}
