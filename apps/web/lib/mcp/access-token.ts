import type { AuthSession } from "../auth/middleware";
import { resolveAccessToken } from "./oauth/store";

/**
 * Verify an OAuth access token issued by ai-fsm (TASK-261) and resolve it to
 * the approving owner/admin's session, with `client` set to the app's audit
 * name (e.g. "claude"). Returns null for unknown, expired or revoked tokens,
 * revoked apps, and users who are no longer owner/admin.
 */
export async function verifyAccessToken(token: string, traceId: string): Promise<AuthSession | null> {
  return resolveAccessToken(token, traceId);
}
