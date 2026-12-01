/**
 * Cloudflare Turnstile server-side check (sign-up is covered by Supabase Auth's own
 * CAPTCHA integration; invites are checked here). Fails closed: a missing secret
 * rejects every request rather than silently skipping the check.
 *
 * Local dev: use Cloudflare's documented test keys (always pass):
 *   site key 1x00000000000000000000AA / secret 1x0000000000000000000000000000000AA
 */
export const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export interface TurnstileResult {
  success: boolean;
  errorCodes: string[];
  action?: string;
}

export async function verifyTurnstile(
  token: string | undefined | null,
  secret: string | undefined,
  opts: { remoteIp?: string | null; expectedAction?: string; fetchImpl?: typeof fetch } = {},
): Promise<TurnstileResult> {
  if (!secret) return { success: false, errorCodes: ['missing-secret'] };
  if (!token || token.length > 2048) return { success: false, errorCodes: ['missing-input-response'] };
  const form = new FormData();
  form.append('secret', secret);
  form.append('response', token);
  if (opts.remoteIp) form.append('remoteip', opts.remoteIp);
  form.append('idempotency_key', crypto.randomUUID());
  let body: { success?: boolean; 'error-codes'?: string[]; action?: string };
  try {
    const res = await (opts.fetchImpl ?? fetch)(SITEVERIFY_URL, { method: 'POST', body: form });
    body = await res.json();
  } catch {
    return { success: false, errorCodes: ['siteverify-unreachable'] };
  }
  const errorCodes = body['error-codes'] ?? [];
  if (!body.success) return { success: false, errorCodes, action: body.action };
  // Test keys return no/empty action; only enforce when Cloudflare reports one.
  if (opts.expectedAction && body.action && body.action !== opts.expectedAction) {
    return { success: false, errorCodes: ['action-mismatch'], action: body.action };
  }
  return { success: true, errorCodes, action: body.action };
}
