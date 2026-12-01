/** Standard error envelope (SPEC §7). */
export type ErrorCode =
  | 'CONFLICT_DRAFT_VERSION'
  | 'QUOTA_EXCEEDED'
  | 'UNAUTHORIZED'
  | 'VALIDATION_FAILED'
  // Phase 0 spike additions; fold into the shared list when Phase 1 lands.
  | 'NOT_FOUND'
  | 'UNSUPPORTED_MEDIA'
  | 'PAYLOAD_TOO_LARGE'
  | 'UPSTREAM_FAILED';

export function errorResponse(status: number, code: ErrorCode, message: string, details: Record<string, unknown> = {}): Response {
  return Response.json({ error: { code, message, details } }, { status });
}
