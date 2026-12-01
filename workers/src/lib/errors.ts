/** Standard error envelope (SPEC §7). */
export type ErrorCode =
  | 'CONFLICT_DRAFT_VERSION'
  | 'QUOTA_EXCEEDED'
  | 'UNAUTHORIZED'
  | 'VALIDATION_FAILED'
  // Additions beyond SPEC §7's four, used by the Worker routes.
  | 'NOT_FOUND'
  | 'UNSUPPORTED_MEDIA'
  | 'PAYLOAD_TOO_LARGE'
  | 'UPSTREAM_FAILED'
  // Phase 1
  | 'FORBIDDEN'
  | 'CONFLICT'
  | 'CAPTCHA_FAILED'
  | 'CONFIG_MISSING';

export function errorResponse(status: number, code: ErrorCode, message: string, details: Record<string, unknown> = {}): Response {
  return Response.json({ error: { code, message, details } }, { status });
}
