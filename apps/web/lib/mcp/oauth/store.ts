import { roleSchema } from "@ai-fsm/domain";
import { query, withDbSession } from "../../db";
import { appendAuditLog } from "../../db/audit";
import type { AuthSession } from "../../auth/middleware";
import type { SessionPayload } from "../../auth/session";
import { ACCESS_TTL_SECONDS, CODE_TTL_SECONDS, REFRESH_TTL_SECONDS } from "./config";
import { ISSUED_SECRET, pkceS256, randomSecret, sha256Hex } from "./crypto";

/**
 * MCP OAuth persistence. The unauthenticated endpoints (register, token,
 * revoke, /api/mcp bearer check) call the SECURITY DEFINER functions from
 * migration 225; Settings uses plain RLS-scoped queries. Raw codes and tokens
 * never leave this module except back to the client that receives them.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AuthMethod = "none" | "client_secret_post" | "client_secret_basic";

export interface OAuthClient {
  id: string;
  account_id: string | null;
  name: string;
  slug: string;
  redirect_uris: string[];
  token_endpoint_auth_method: AuthMethod;
  client_secret_hash: string | null;
  revoked: boolean;
}

export class RegistrationLimitError extends Error {}

export async function registerClient(input: {
  name: string;
  slug: string;
  redirectUris: string[];
  authMethod: AuthMethod;
}): Promise<{ clientId: string; clientSecret: string | null }> {
  const clientSecret = input.authMethod === "none" ? null : randomSecret();
  try {
    const rows = await query<{ id: string }>(
      `SELECT mcp_oauth_register_client($1, $2, $3, $4, $5) AS id`,
      [input.name, input.slug, input.redirectUris, input.authMethod, clientSecret && sha256Hex(clientSecret)],
    );
    return { clientId: rows[0].id, clientSecret };
  } catch (err) {
    if (err instanceof Error && err.message.includes("mcp_oauth_registration_limit")) {
      throw new RegistrationLimitError("too many pending registrations");
    }
    throw err;
  }
}

export async function getClient(clientId: string): Promise<OAuthClient | null> {
  if (!UUID.test(clientId)) return null;
  const rows = await query<Record<string, unknown>>(`SELECT * FROM mcp_oauth_client($1)`, [clientId]);
  return (rows[0] as unknown as OAuthClient | undefined) ?? null;
}

/**
 * Consent approved: mint a one-time code in the approver's own DB session
 * (the function claims the app for their account) and audit the approval.
 * Returns the raw code, or null when the app is revoked or owned elsewhere.
 */
export async function issueAuthorizationCode(
  session: SessionPayload & { traceId: string },
  input: { clientId: string; redirectUri: string; codeChallenge: string; resource: string; scope: string },
): Promise<string | null> {
  const code = randomSecret();
  return withDbSession(session, async (db) => {
    const { rows } = await db.query<{ ok: boolean }>(
      `SELECT mcp_oauth_issue_code($1, $2, $3, $4, $5, $6, $7) AS ok`,
      [
        input.clientId,
        sha256Hex(code),
        input.redirectUri,
        input.codeChallenge,
        input.resource,
        input.scope,
        CODE_TTL_SECONDS,
      ],
    );
    if (!rows[0]?.ok) return null;
    await appendAuditLog(db, {
      account_id: session.accountId,
      entity_type: "mcp_oauth_client",
      entity_id: input.clientId,
      action: "update",
      actor_id: session.userId,
      trace_id: session.traceId,
      new_value: { approved: true, redirect_uri: input.redirectUri, scope: input.scope },
    });
    return code;
  });
}

export interface IssuedTokens {
  accessToken: string;
  refreshToken: string;
  scope: string;
}

/** authorization_code grant. Null = invalid_grant (the code is burned either way). */
export async function exchangeAuthorizationCode(input: {
  code: string;
  clientId: string;
  redirectUri: string;
  codeVerifier: string;
}): Promise<IssuedTokens | null> {
  if (!ISSUED_SECRET.test(input.code)) return null;
  const accessToken = randomSecret();
  const refreshToken = randomSecret();
  const rows = await query<{ scope: string | null }>(
    `SELECT mcp_oauth_exchange_code($1, $2, $3, $4, $5, $6, $7, $8) AS scope`,
    [
      sha256Hex(input.code),
      input.clientId,
      input.redirectUri,
      pkceS256(input.codeVerifier),
      sha256Hex(accessToken),
      ACCESS_TTL_SECONDS,
      sha256Hex(refreshToken),
      REFRESH_TTL_SECONDS,
    ],
  );
  const scope = rows[0]?.scope;
  return scope ? { accessToken, refreshToken, scope } : null;
}

/** refresh_token grant with rotation. Null = invalid_grant. */
export async function rotateRefreshToken(input: {
  refreshToken: string;
  clientId: string;
}): Promise<IssuedTokens | null> {
  if (!ISSUED_SECRET.test(input.refreshToken)) return null;
  const accessToken = randomSecret();
  const refreshToken = randomSecret();
  const rows = await query<{ scope: string | null }>(
    `SELECT mcp_oauth_refresh($1, $2, $3, $4, $5, $6) AS scope`,
    [
      sha256Hex(input.refreshToken),
      input.clientId,
      sha256Hex(accessToken),
      ACCESS_TTL_SECONDS,
      sha256Hex(refreshToken),
      REFRESH_TTL_SECONDS,
    ],
  );
  const scope = rows[0]?.scope;
  return scope ? { accessToken, refreshToken, scope } : null;
}

/** RFC 7009: revoke the token's family if it belongs to this client. */
export async function revokeClientToken(token: string, clientId: string): Promise<void> {
  if (!ISSUED_SECRET.test(token)) return;
  await query(`SELECT mcp_oauth_revoke_token($1, $2)`, [sha256Hex(token), clientId]);
}

/**
 * Resolve an access token to the approving user's session, with `client`
 * set to the app's audit slug. Null for unknown, expired or revoked tokens,
 * revoked apps, and users no longer owner/admin.
 */
export async function resolveAccessToken(token: string, traceId: string): Promise<AuthSession | null> {
  if (!ISSUED_SECRET.test(token)) return null;
  const rows = await query<{ user_id: string; account_id: string; role: string; client_slug: string }>(
    `SELECT user_id, account_id, role, client_slug FROM mcp_oauth_verify_access($1)`,
    [sha256Hex(token)],
  );
  const row = rows[0];
  if (!row) return null;
  const role = roleSchema.safeParse(row.role);
  if (!role.success) return null;
  return { userId: row.user_id, accountId: row.account_id, role: role.data, traceId, client: row.client_slug };
}

export interface ConnectedApp extends Record<string, unknown> {
  id: string;
  name: string;
  redirect_uris: string[];
  approved_at: string | null;
  last_used_at: string | null;
}

/** Settings → Connected apps: this account's approved, unrevoked apps (RLS). */
export async function listConnectedApps(session: SessionPayload): Promise<ConnectedApp[]> {
  return withDbSession(session, async (db) => {
    const { rows } = await db.query<ConnectedApp>(
      `SELECT id, name, redirect_uris, approved_at, last_used_at
       FROM mcp_oauth_clients
       WHERE account_id = $1 AND revoked_at IS NULL
       ORDER BY approved_at DESC NULLS LAST, created_at DESC`,
      [session.accountId],
    );
    return rows;
  });
}

/**
 * Revoke an app: its row and every token it holds, at once, under RLS. The
 * next /api/mcp call with any of its tokens gets 401. False if not found.
 */
export async function revokeConnectedApp(
  session: SessionPayload & { traceId: string },
  clientId: string,
): Promise<boolean> {
  if (!UUID.test(clientId)) return false;
  return withDbSession(session, async (db) => {
    const updated = await db.query<{ id: string; name: string }>(
      `UPDATE mcp_oauth_clients SET revoked_at = now()
       WHERE id = $1 AND account_id = $2 AND revoked_at IS NULL
       RETURNING id, name`,
      [clientId, session.accountId],
    );
    if (updated.rowCount === 0) return false;
    await db.query(
      `UPDATE mcp_oauth_tokens SET revoked_at = now()
       WHERE client_id = $1 AND account_id = $2 AND revoked_at IS NULL`,
      [clientId, session.accountId],
    );
    await appendAuditLog(db, {
      account_id: session.accountId,
      entity_type: "mcp_oauth_client",
      entity_id: clientId,
      action: "update",
      actor_id: session.userId,
      trace_id: session.traceId,
      new_value: { revoked: true, name: updated.rows[0].name },
    });
    return true;
  });
}
