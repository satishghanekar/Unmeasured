/**
 * Cloudflare Turnstile widget (sign-up / sign-in and invites). The token it produces is
 * verified server-side: by Supabase Auth's built-in CAPTCHA for sign-in, and by the
 * Worker (/api/invites*) for invites. Without VITE_TURNSTILE_SITE_KEY (demo/dev) it
 * renders a notice and hands back a placeholder token the demo backend ignores.
 */
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { config, isDemoMode } from '../lib/config';

declare global {
  interface Window {
    turnstile?: {
      render: (el: HTMLElement, opts: Record<string, unknown>) => string;
      remove: (id: string) => void;
      reset: (id: string) => void;
    };
  }
}

const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let scriptPromise: Promise<void> | null = null;

function loadScript(): Promise<void> {
  scriptPromise ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = SCRIPT_SRC;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      scriptPromise = null;
      reject(new Error('Turnstile failed to load'));
    };
    document.head.appendChild(s);
  });
  return scriptPromise;
}

export const DEMO_TURNSTILE_TOKEN = 'demo-turnstile-token';

export interface TurnstileProps {
  action: 'signin' | 'invite_create' | 'invite_accept';
  onToken: (token: string | null) => void;
}

export function Turnstile({ action, onToken }: TurnstileProps) {
  const { t, i18n } = useTranslation();
  const ref = React.useRef<HTMLDivElement>(null);
  const onTokenRef = React.useRef(onToken);
  onTokenRef.current = onToken;
  const enabled = Boolean(config.turnstileSiteKey);

  React.useEffect(() => {
    if (!enabled) {
      onTokenRef.current(isDemoMode ? DEMO_TURNSTILE_TOKEN : null);
      return;
    }
    let id: string | undefined;
    let cancelled = false;
    void loadScript().then(() => {
      if (cancelled || !ref.current || !window.turnstile) return;
      id = window.turnstile.render(ref.current, {
        sitekey: config.turnstileSiteKey,
        action,
        language: i18n.language,
        theme: 'light',
        size: 'flexible',
        callback: (tok: string) => onTokenRef.current(tok),
        'expired-callback': () => onTokenRef.current(null),
        'error-callback': () => onTokenRef.current(null),
      });
    });
    return () => {
      cancelled = true;
      if (id && window.turnstile) window.turnstile.remove(id);
    };
  }, [enabled, action, i18n.language]);

  if (!enabled) {
    return <p className="rounded-lg bg-sunken px-4 py-3 text-sm text-muted-foreground">{t('turnstile.notConfigured')}</p>;
  }
  return <div ref={ref} aria-label={t('turnstile.label')} className="min-h-[65px]" />;
}
