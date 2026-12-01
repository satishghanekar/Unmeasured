/**
 * App frame. Phones: header + bottom tab bar (thumb reach). Tablets/desktop (md+):
 * a left navigation rail, so iPad split views get the full width. Cook Mode hides
 * the rail entirely (SPEC §3) via the `immersive` route handle.
 */
import { BookOpen, ChefHat, CloudOff, Mic, Settings } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useSession } from '../auth/session';
import { cn } from '../lib/utils';
import { LogoMark, Wordmark } from './Logo';
import type { Action } from '../auth/permissions';

interface Tab {
  to: string;
  labelKey: string;
  icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  requires?: Action;
}

const TABS: Tab[] = [
  { to: '/vault', labelKey: 'nav.vault', icon: BookOpen },
  { to: '/capture', labelKey: 'nav.capture', icon: Mic, requires: 'recipe.capture' },
  { to: '/cook', labelKey: 'nav.cook', icon: ChefHat },
  { to: '/settings', labelKey: 'nav.settings', icon: Settings },
];

function useOnline() {
  const [online, setOnline] = React.useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  React.useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

export function AppShell() {
  const { t } = useTranslation();
  const session = useSession();
  const online = useOnline();
  const location = useLocation();
  const immersive = /^\/recipes\/[^/]+\/cook/.test(location.pathname);
  const tabs = TABS.filter((tab) => !tab.requires || session.can(tab.requires));
  const mainRef = React.useRef<HTMLElement>(null);

  // Move focus to the new page on navigation so screen-reader users land on content.
  const first = React.useRef(true);
  React.useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    mainRef.current?.focus();
  }, [location.pathname]);

  return (
    <div className="paper flex min-h-dvh flex-col md:flex-row">
      <a href="#main" className="sr-only-focusable fixed left-3 top-3 z-[60] rounded-lg bg-card px-4 py-3 font-semibold shadow-card">
        {t('app.skipToContent')}
      </a>

      {!immersive && (
        <nav aria-label={t('nav.main')} className="hidden md:sticky md:top-0 md:flex md:h-dvh md:w-56 md:shrink-0 md:flex-col md:gap-1 md:border-r md:border-border md:bg-card md:p-4 lg:w-64">
          <div className="mb-6 px-2 pt-2">
            <Wordmark />
          </div>
          <ul className="flex flex-col gap-1">
            {tabs.map((tab) => (
              <li key={tab.to}>
                <NavLink
                  to={tab.to}
                  className={({ isActive }) =>
                    cn(
                      'flex min-h-14 items-center gap-3 rounded-lg px-4 text-base font-semibold no-underline transition-colors',
                      isActive ? 'bg-accent text-accent-foreground' : 'text-foreground hover:bg-sunken',
                    )
                  }
                >
                  <tab.icon className="size-6" aria-hidden />
                  {t(tab.labelKey)}
                </NavLink>
              </li>
            ))}
          </ul>
          {session.activeVault && (
            <p className="mt-auto px-2 text-sm text-muted-foreground">{session.activeVault.name}</p>
          )}
        </nav>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        {!immersive && (
          <header className="sticky top-0 z-30 flex items-center gap-3 border-b border-border bg-background/95 px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))] backdrop-blur md:hidden">
            <LogoMark className="size-8" />
            <span className="truncate font-display text-lg font-semibold">{session.activeVault?.name ?? t('app.name')}</span>
          </header>
        )}

        {session.demo && (
          <p className="border-b border-border bg-pending-tint px-4 py-2 text-sm font-medium text-pending" role="note">
            {t('app.demoBanner')}
          </p>
        )}
        {!online && (
          <p className="flex items-center gap-2 border-b border-border bg-sunken px-4 py-2 text-sm font-medium text-foreground" role="status">
            <CloudOff className="size-4" aria-hidden />
            {t('app.offline')}
          </p>
        )}

        <main id="main" ref={mainRef} tabIndex={-1} className="flex-1 outline-none pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:pb-0">
          <Outlet />
        </main>
      </div>

      {!immersive && (
        <nav
          aria-label={t('nav.main')}
          className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
        >
          <ul className="mx-auto grid max-w-xl" style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}>
            {tabs.map((tab) => (
              <li key={tab.to}>
                <NavLink
                  to={tab.to}
                  className={({ isActive }) =>
                    cn(
                      'flex min-h-16 flex-col items-center justify-center gap-0.5 px-1 text-sm font-semibold no-underline',
                      isActive ? 'text-primary-strong' : 'text-muted-foreground',
                    )
                  }
                >
                  {({ isActive }) => (
                    <>
                      <span className={cn('flex h-8 w-14 items-center justify-center rounded-full transition-colors', isActive && 'bg-accent')}>
                        <tab.icon className="size-6" aria-hidden />
                      </span>
                      <span className="max-w-full truncate">{t(tab.labelKey)}</span>
                    </>
                  )}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </div>
  );
}
