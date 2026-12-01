/**
 * Runtime config from Vite env. Anything missing switches the app into "demo mode":
 * a local, fake household so the UI can be previewed before Supabase/Cloudflare exist.
 * See .env.example.
 */
const env = import.meta.env;

export const config = {
  supabaseUrl: env.VITE_SUPABASE_URL ?? '',
  supabaseAnonKey: env.VITE_SUPABASE_ANON_KEY ?? '',
  workerApiUrl: (env.VITE_WORKER_API_URL ?? '').replace(/\/$/, ''),
  turnstileSiteKey: env.VITE_TURNSTILE_SITE_KEY ?? '',
};

export const isDemoMode = !config.supabaseUrl || !config.supabaseAnonKey;
