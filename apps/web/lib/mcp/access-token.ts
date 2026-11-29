import type { AuthSession } from "../auth/middleware";

/**
 * Verify an OAuth access token issued by ai-fsm and resolve it to the owner
 * session, with `client` set to the OAuth client's registered name. Returns
 * null for unknown, expired or revoked tokens.
 *
 * OAuth lands in TASK-261 step 3; until then no access token is valid.
 */
export async function verifyAccessToken(
  _token: string,
  _traceId: string,
): Promise<AuthSession | null> {
  return null;
}
