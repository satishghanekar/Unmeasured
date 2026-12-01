import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { config, isDemoMode } from './config';

let client: SupabaseClient | null = null;

/** Null in demo mode (no Supabase project configured). */
export function getSupabase(): SupabaseClient | null {
  if (isDemoMode) return null;
  client ??= createClient(config.supabaseUrl, config.supabaseAnonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce' },
  });
  return client;
}
