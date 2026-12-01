import { useTranslation } from 'react-i18next';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { SessionProvider, useSession } from '../auth/session';
import { AppShell } from '../components/AppShell';
import { CreateVaultPage, InvitePage, SignInPage } from '../pages/AuthPages';
import { CapturePage } from '../pages/CapturePage';
import { CookIndexPage } from '../pages/PlaceholderPages';
import { CookPage } from '../pages/CookPage';
import { SharedRecipePage } from '../pages/SharedRecipePage';
import { RecipePage } from '../pages/RecipePage';
import { ReviewPage } from '../pages/ReviewPage';
import { OutboxRunner } from '../components/OutboxRunner';
import { SettingsPage } from '../pages/SettingsPage';
import { VaultPage } from '../pages/VaultPage';
import type { VaultRepo } from '../data/repo';

function Gate() {
  const { t } = useTranslation();
  const session = useSession();
  if (session.status === 'loading') {
    return (
      <p role="status" className="p-8 text-center text-muted-foreground">
        {t('common.loading')}
      </p>
    );
  }
  if (session.status === 'signed_out') return <SignInPage />;
  if (!session.activeVault) return <CreateVaultPage />;
  return (
    <>
      <OutboxRunner />
      <AppShell />
    </>
  );
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/invite/:token" element={<InvitePage />} />
      <Route path="/share/:token" element={<SharedRecipePage />} />
      <Route element={<Gate />}>
        <Route path="/vault" element={<VaultPage />} />
        <Route path="/capture" element={<CapturePage />} />
        <Route path="/cook" element={<CookIndexPage />} />
        <Route path="/recipes/:id" element={<RecipePage />} />
        <Route path="/recipes/:id/review" element={<ReviewPage />} />
        <Route path="/recipes/:id/cook" element={<CookPage />} />
        <Route path="/settings" element={<SettingsPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/vault" replace />} />
    </Routes>
  );
}

export function App({ repoOverride }: { repoOverride?: VaultRepo }) {
  return (
    <SessionProvider repoOverride={repoOverride}>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </SessionProvider>
  );
}
