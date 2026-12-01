/** Service-worker update prompt: new versions never swap in mid-recording without asking. */
import { RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { Button } from '../components/ui/button';

export function UpdatePrompt() {
  const { t } = useTranslation();
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW();
  if (!needRefresh) return null;
  return (
    <div role="status" className="fixed inset-x-4 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-50 mx-auto flex max-w-md items-center gap-3 rounded-xl border border-border bg-card p-4 shadow-card md:bottom-6">
      <span className="flex-1 font-semibold">{t('app.updateReady')}</span>
      <Button size="sm" onClick={() => void updateServiceWorker(true)}>
        <RefreshCw aria-hidden />
        {t('app.update')}
      </Button>
    </div>
  );
}
