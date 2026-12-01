import { Mail } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';
import { useSession } from '../auth/session';
import { LanguageSwitcher } from '../components/LanguageSwitcher';
import { Wordmark } from '../components/Logo';
import { Turnstile } from '../components/Turnstile';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { Input } from '../components/ui/input';
import { Label } from '../components/ui/label';
import { setUiLang, type UiLang } from '../i18n';
import { config } from '../lib/config';
import { getSupabase } from '../lib/supabase';

const PENDING_INVITE_KEY = 'unmeasured:pending_invite';

function AuthFrame({ title, body, children }: { title: string; body: string; children: React.ReactNode }) {
  const { t } = useTranslation();
  React.useEffect(() => {
    document.title = `${title} · Unmeasured`;
  }, [title]);
  return (
    <main id="main" className="paper flex min-h-dvh flex-col items-center justify-center px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-8 flex justify-center">
          <Wordmark />
        </div>
        <Card className="p-6 md:p-8">
          <h1 className="text-3xl font-semibold">{title}</h1>
          <p className="mt-2 text-muted-foreground">{body}</p>
          <div className="mt-6">{children}</div>
        </Card>
        <p className="mt-6 text-center font-display text-lg italic text-muted-foreground">{t('app.tagline')}</p>
        <section aria-labelledby="auth-lang" className="mt-6">
          <h2 id="auth-lang" className="sr-only">
            {t('settings.language')}
          </h2>
          <LanguageSwitcher labelledBy="auth-lang" />
        </section>
      </div>
    </main>
  );
}

/** Magic-link sign-in; also sign-up (Supabase creates the account on first link). Turnstile-gated. */
export function SignInPage() {
  const { t } = useTranslation();
  const session = useSession();
  const [email, setEmail] = React.useState('');
  const [captcha, setCaptcha] = React.useState<string | null>(null);
  const [state, setState] = React.useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const needsCaptcha = Boolean(config.turnstileSiteKey);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (session.continueDemo) return void session.continueDemo();
    const sb = getSupabase();
    if (!sb) return;
    setState('sending');
    const next = sessionStorage.getItem(PENDING_INVITE_KEY) ? `/invite/${sessionStorage.getItem(PENDING_INVITE_KEY)}` : '/vault';
    const { error } = await sb.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: `${location.origin}${next}`, captchaToken: captcha ?? undefined, shouldCreateUser: true },
    });
    setState(error ? 'error' : 'sent');
  }

  return (
    <AuthFrame title={t('auth.title')} body={t('auth.body')}>
      {state === 'sent' ? (
        <p role="status" className="flex items-start gap-3 rounded-lg bg-verified-tint p-4 font-semibold text-verified">
          <Mail className="mt-0.5 size-5 shrink-0" aria-hidden />
          {t('auth.checkEmail')}
        </p>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4">
          {!session.demo && (
            <div className="flex flex-col gap-2">
              <Label htmlFor="email">{t('auth.emailLabel')}</Label>
              <Input id="email" type="email" autoComplete="email" inputMode="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
          )}
          {!session.demo && <Turnstile action="signin" onToken={setCaptcha} />}
          {state === 'error' && (
            <p role="alert" className="rounded-lg bg-danger-tint px-4 py-3 text-danger">
              {t('common.error')}
            </p>
          )}
          <Button type="submit" size="lg" disabled={state === 'sending' || (needsCaptcha && !captcha && !session.demo)}>
            {session.demo ? t('nav.vault') : state === 'sending' ? t('auth.sending') : t('auth.sendLink')}
          </Button>
        </form>
      )}
    </AuthFrame>
  );
}

/** Signed in but in no vault yet: create one (becomes owner). */
export function CreateVaultPage() {
  const { t, i18n } = useTranslation();
  const session = useSession();
  const [name, setName] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(false);
    try {
      const id = await session.repo.createVault(name.trim(), i18n.language as UiLang);
      await session.refreshVaults();
      session.selectVault(id);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame title={t('auth.noVaultTitle')} body={t('auth.noVaultBody')}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <Label htmlFor="vault-name">{t('auth.vaultNameLabel')}</Label>
          <Input id="vault-name" required maxLength={120} placeholder={t('auth.vaultNamePlaceholder')} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        {error && (
          <p role="alert" className="rounded-lg bg-danger-tint px-4 py-3 text-danger">
            {t('common.error')}
          </p>
        )}
        <Button type="submit" size="lg" disabled={busy || !name.trim()}>
          {t('auth.createVault')}
        </Button>
      </form>
    </AuthFrame>
  );
}

/** /invite/:token — Turnstile + "Join vault". Remembers the token across the magic-link round trip. */
export function InvitePage() {
  const { t } = useTranslation();
  const { token = '' } = useParams();
  const session = useSession();
  const navigate = useNavigate();
  const [captcha, setCaptcha] = React.useState<string | null>(null);
  const [state, setState] = React.useState<'idle' | 'joining' | 'joined' | 'invalid' | 'error'>('idle');

  React.useEffect(() => {
    if (token) sessionStorage.setItem(PENDING_INVITE_KEY, token);
  }, [token]);

  if (session.status === 'signed_out') return <SignInPage />;

  async function join() {
    if (!captcha) return;
    setState('joining');
    try {
      const r = await session.repo.acceptInvite(token, captcha);
      sessionStorage.removeItem(PENDING_INVITE_KEY);
      await session.refreshVaults();
      session.selectVault(r.vault_id);
      const vault = session.vaults.find((v) => v.id === r.vault_id);
      if (vault) void setUiLang(vault.ui_language);
      setState('joined');
      navigate('/vault', { replace: true });
    } catch (e) {
      const status = (e as { status?: number }).status;
      setState(status === 404 || status === 409 ? 'invalid' : 'error');
    }
  }

  return (
    <AuthFrame title={t('invite.joinTitle')} body={t('invite.joinBody')}>
      <div className="flex flex-col gap-4">
        <Turnstile action="invite_accept" onToken={setCaptcha} />
        {state === 'invalid' && (
          <p role="alert" className="rounded-lg bg-danger-tint px-4 py-3 text-danger">
            {t('invite.invalid')}
          </p>
        )}
        {state === 'error' && (
          <p role="alert" className="rounded-lg bg-danger-tint px-4 py-3 text-danger">
            {t('common.error')}
          </p>
        )}
        {state === 'joined' && <p role="status">{t('invite.joined')}</p>}
        <Button size="lg" onClick={() => void join()} disabled={!captcha || state === 'joining'}>
          {state === 'joining' ? t('invite.joining') : t('invite.join')}
        </Button>
      </div>
    </AuthFrame>
  );
}
