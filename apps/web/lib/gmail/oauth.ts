import type { PoolClient } from "pg";
import { decryptJson, encryptJson } from "@/lib/crypto";
import { withDbSession } from "@/lib/db";
import { getOwnerContext } from "@/lib/db/phone";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { consentCsrfToken, verifyConsentCsrfToken } from "@/lib/mcp/oauth/crypto";
import { publicBaseUrl } from "@/lib/mcp/oauth/config";

// Owner connects the business Google Workspace mailbox, read-only. State lives
// in the existing integration_settings table (provider 'gmail'): config
// { email, history_id, connected_by }, secrets = encryptJson({ refresh_token }).
// Plain fetch to Google's endpoints; no googleapis dependency.

export const GMAIL_MAILBOX = "nicolasgaron@mydovetails.com";
export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
export const CALLBACK_PATH = "/api/gmail/callback";

const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const PROFILE_ENDPOINT = "https://gmail.googleapis.com/gmail/v1/users/me/profile";

const STATE_BINDING = ["gmail-connect"];

export function isGmailConfigured(): boolean {
  const env = getEnv();
  return !!env.GOOGLE_OAUTH_CLIENT_ID && !!env.GOOGLE_OAUTH_CLIENT_SECRET;
}

/** Redirect URI derived from the public base URL (null when unknown). */
export function gmailRedirectUri(req: Request): string | null {
  const base = publicBaseUrl(req);
  return base ? `${base}${CALLBACK_PATH}` : null;
}

/** State bound to the signed-in user, valid 15 minutes. */
export function signGmailState(userId: string): string {
  return consentCsrfToken(getEnv().AUTH_SECRET, userId, STATE_BINDING);
}

export function verifyGmailState(userId: string, state: string): boolean {
  return verifyConsentCsrfToken(getEnv().AUTH_SECRET, userId, STATE_BINDING, state);
}

export function authUrl(state: string, redirectUri: string): string {
  const params = new URLSearchParams({
    client_id: getEnv().GOOGLE_OAUTH_CLIENT_ID ?? "",
    redirect_uri: redirectUri,
    response_type: "code",
    scope: GMAIL_SCOPE,
    access_type: "offline",
    prompt: "consent",
    login_hint: GMAIL_MAILBOX,
    state,
  });
  return `${AUTH_ENDPOINT}?${params.toString()}`;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  error?: string;
}

async function tokenRequest(body: Record<string, string>): Promise<TokenResponse> {
  const env = getEnv();
  const res = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.GOOGLE_OAUTH_CLIENT_ID ?? "",
      client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET ?? "",
      ...body,
    }),
  });
  const json = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok) return { error: json.error ?? `http_${res.status}` };
  return json;
}

/** The mailbox address an access token belongs to. */
async function fetchMailboxEmail(accessToken: string): Promise<string | null> {
  const res = await fetch(PROFILE_ENDPOINT, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) return null;
  const json = (await res.json().catch(() => ({}))) as { emailAddress?: string };
  return json.emailAddress?.toLowerCase() ?? null;
}

export type ConnectResult =
  | { ok: true; email: string }
  | { ok: false; message: string };

/** Exchange the callback code, verify the mailbox, return the refresh token. */
export async function exchangeCode(
  code: string,
  redirectUri: string,
): Promise<ConnectResult & { refreshToken?: string }> {
  const tokens = await tokenRequest({
    code,
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
  });
  if (!tokens.access_token || !tokens.refresh_token) {
    return { ok: false, message: "Google did not return access. Try Connect again." };
  }
  const email = await fetchMailboxEmail(tokens.access_token);
  if (email !== GMAIL_MAILBOX) {
    return { ok: false, message: `Connect ${GMAIL_MAILBOX}` };
  }
  return { ok: true, email, refreshToken: tokens.refresh_token };
}

export interface GmailRow {
  enabled: boolean;
  email: string | null;
  historyId: string | null;
  connectedBy: string | null;
  refreshToken: string | null;
  status: "connected" | "error" | "disconnected";
  statusDetail: string | null;
  lastCheckedAt: string | null;
}

/** Load the account's Gmail row (secrets decrypted). Needs an owner/admin-scoped client. */
export async function loadGmailRow(
  client: PoolClient,
  accountId: string,
): Promise<GmailRow | null> {
  const { rows } = await client.query<{
    enabled: boolean;
    config: { email?: string; history_id?: string | null; connected_by?: string | null } | null;
    secrets: Buffer | null;
    status: GmailRow["status"];
    status_detail: string | null;
    last_checked_at: string | null;
  }>(
    `SELECT enabled, config, secrets, status, status_detail, last_checked_at
     FROM integration_settings WHERE account_id = $1 AND provider = 'gmail'`,
    [accountId],
  );
  const row = rows[0];
  if (!row) return null;
  const secrets = row.secrets
    ? decryptJson<{ refresh_token?: string }>(row.secrets)
    : null;
  return {
    enabled: row.enabled,
    email: row.config?.email ?? null,
    historyId: row.config?.history_id ?? null,
    connectedBy: row.config?.connected_by ?? null,
    refreshToken: secrets?.refresh_token ?? null,
    status: row.status,
    statusDetail: row.status_detail,
    lastCheckedAt: row.last_checked_at,
  };
}

/** Upsert the connected mailbox. Keeps history_id when reconnecting the same mailbox. */
export async function saveGmailConnection(
  client: PoolClient,
  args: { accountId: string; email: string; refreshToken: string; connectedBy: string },
): Promise<void> {
  const existing = await loadGmailRow(client, args.accountId);
  const historyId = existing?.email === args.email ? existing.historyId : null;
  await client.query(
    `INSERT INTO integration_settings
       (account_id, provider, enabled, environment, config, secrets, status, status_detail)
     VALUES ($1, 'gmail', true, 'production', $2, $3, 'connected', NULL)
     ON CONFLICT (account_id, provider) DO UPDATE
       SET enabled = true,
           config = EXCLUDED.config,
           secrets = EXCLUDED.secrets,
           status = 'connected',
           status_detail = NULL`,
    [
      args.accountId,
      JSON.stringify({
        email: args.email,
        history_id: historyId,
        connected_by: args.connectedBy,
      }),
      encryptJson({ refresh_token: args.refreshToken }),
    ],
  );
}

/** Forget the token and mark the mailbox disconnected. */
export async function disconnectGmail(client: PoolClient, accountId: string): Promise<void> {
  await client.query(
    `UPDATE integration_settings
        SET enabled = false, secrets = NULL, status = 'disconnected', status_detail = NULL,
            config = jsonb_set(coalesce(config, '{}'::jsonb), '{history_id}', 'null'::jsonb)
      WHERE account_id = $1 AND provider = 'gmail'`,
    [accountId],
  );
}

async function markError(accountId: string, userId: string, detail: string): Promise<void> {
  await withDbSession({ userId, accountId, role: "owner" }, (client) =>
    client.query(
      `UPDATE integration_settings SET status = 'error', status_detail = $2
        WHERE account_id = $1 AND provider = 'gmail'`,
      [accountId, detail],
    ),
  );
}

/**
 * A fresh access token for the connected mailbox, refreshed from the stored
 * refresh token. Null when not connected or Google refuses the refresh (the
 * row is then marked 'error' so the Settings panel shows it).
 */
export async function getGmailAccessToken(
  accountId: string,
): Promise<{ accessToken: string; email: string } | null> {
  const owner = await getOwnerContext();
  if (owner.accountId !== accountId) return null;
  const row = await withDbSession(
    { userId: owner.userId, accountId, role: "owner" },
    (client) => loadGmailRow(client, accountId),
  );
  if (!row || row.status === "disconnected" || !row.refreshToken || !row.email) return null;

  let tokens: TokenResponse;
  try {
    tokens = await tokenRequest({
      refresh_token: row.refreshToken,
      grant_type: "refresh_token",
    });
  } catch (error) {
    logger.error("gmail token refresh failed", error);
    return null;
  }
  if (!tokens.access_token) {
    await markError(
      accountId,
      owner.userId,
      tokens.error === "invalid_grant"
        ? "Google access was revoked. Reconnect Gmail."
        : `Google refused the token refresh (${tokens.error ?? "unknown"})`,
    );
    return null;
  }
  return { accessToken: tokens.access_token, email: row.email };
}
