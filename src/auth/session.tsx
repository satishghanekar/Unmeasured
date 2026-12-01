/**
 * Session + active vault + role, for the whole app. Two backends:
 *  - Supabase (real): magic-link auth, RLS-scoped data, Worker for invites.
 *  - Demo (no env configured): a local sample household with a role switcher.
 */
import * as React from 'react';
import type { Role } from './permissions';
import { can, type Action } from './permissions';
import type { VaultRepo } from '../data/repo';
import { createSupabaseRepo } from '../data/supabaseRepo';
import type { VaultSummary } from '../data/types';
import { createDemoRepo, DEMO_USER_ID, getDemoRole, setDemoRole } from '../demo/demoRepo';
import { getSupabase } from '../lib/supabase';
import { safeSignOut, type SignOutResult } from '../db/signOut';

export type SessionStatus = 'loading' | 'signed_out' | 'signed_in';

export interface SessionValue {
  status: SessionStatus;
  demo: boolean;
  userId: string | null;
  email: string | null;
  vaults: VaultSummary[];
  activeVault: VaultSummary | null;
  role: Role | null;
  repo: VaultRepo;
  can: (action: Action) => boolean;
  refreshVaults: () => Promise<void>;
  selectVault: (id: string) => void;
  /** Guarded sign-out (SPEC §6.2). Returns 'blocked' if unsynced recordings exist. */
  signOut: (opts?: { discardUnsynced?: boolean }) => Promise<SignOutResult>;
  /** Demo only. */
  previewAsRole?: (role: Role) => void;
  /** Demo only: "sign back in" after a demo sign-out. */
  continueDemo?: () => Promise<void>;
}

const SessionContext = React.createContext<SessionValue | null>(null);

const ACTIVE_VAULT_KEY = 'unmeasured:active_vault';

function readActiveVaultId(): string | null {
  try {
    return localStorage.getItem(ACTIVE_VAULT_KEY);
  } catch {
    return null;
  }
}

export function SessionProvider({ children, repoOverride }: { children: React.ReactNode; repoOverride?: VaultRepo }) {
  const supabase = getSupabase();
  const demo = !supabase;
  const repo = React.useMemo(() => repoOverride ?? (supabase ? createSupabaseRepo(supabase) : createDemoRepo()), [supabase, repoOverride]);

  const [status, setStatus] = React.useState<SessionStatus>('loading');
  const [userId, setUserId] = React.useState<string | null>(null);
  const [email, setEmail] = React.useState<string | null>(null);
  const [vaults, setVaults] = React.useState<VaultSummary[]>([]);
  const [activeVaultId, setActiveVaultId] = React.useState<string | null>(readActiveVaultId);

  const refreshVaults = React.useCallback(async () => {
    setVaults(await repo.listVaults());
  }, [repo]);

  React.useEffect(() => {
    if (demo) {
      setUserId(DEMO_USER_ID);
      setEmail('you@example.com');
      void refreshVaults().then(() => setStatus('signed_in'));
      return;
    }
    let cancelled = false;
    const apply = async (session: { user: { id: string; email?: string } } | null) => {
      if (cancelled) return;
      if (!session) {
        setUserId(null);
        setEmail(null);
        setVaults([]);
        setStatus('signed_out');
        return;
      }
      setUserId(session.user.id);
      setEmail(session.user.email ?? null);
      try {
        await refreshVaults();
      } finally {
        if (!cancelled) setStatus('signed_in');
      }
    };
    void supabase!.auth.getSession().then(({ data }) => apply(data.session));
    const { data: sub } = supabase!.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'USER_UPDATED') void apply(session);
    });
    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
  }, [demo, supabase, refreshVaults]);

  const activeVault = vaults.find((v) => v.id === activeVaultId) ?? vaults[0] ?? null;
  const role = activeVault?.role ?? null;

  const selectVault = React.useCallback((id: string) => {
    setActiveVaultId(id);
    try {
      localStorage.setItem(ACTIVE_VAULT_KEY, id);
    } catch {
      /* ignore */
    }
  }, []);

  const signOut = React.useCallback(
    async (opts: { discardUnsynced?: boolean } = {}) => {
      const result = await safeSignOut({
        discardUnsynced: opts.discardUnsynced,
        signOut: async () => {
          if (supabase) await supabase.auth.signOut({ scope: 'local' });
        },
      });
      if (result.status === 'signed_out') {
        setVaults([]);
        setUserId(null);
        setStatus('signed_out');
      }
      return result;
    },
    [supabase],
  );

  const previewAsRole = React.useCallback(
    (r: Role) => {
      setDemoRole(r);
      void refreshVaults();
    },
    [refreshVaults],
  );

  const value: SessionValue = {
    status,
    demo,
    userId,
    email,
    vaults,
    activeVault,
    role,
    repo,
    can: (action) => can(role, action),
    refreshVaults,
    selectVault,
    signOut,
    previewAsRole: demo ? previewAsRole : undefined,
    continueDemo: demo
      ? async () => {
          setUserId(DEMO_USER_ID);
          setEmail('you@example.com');
          await refreshVaults();
          setStatus('signed_in');
        }
      : undefined,
  };
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const v = React.useContext(SessionContext);
  if (!v) throw new Error('useSession outside SessionProvider');
  return v;
}

export { getDemoRole };
