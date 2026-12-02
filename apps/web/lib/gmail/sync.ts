import { query, withDbSession } from "@/lib/db";
import { getOwnerContext } from "@/lib/db/phone";
import { findClientByContact } from "@/lib/clients/match";
import { hasRecentInbound, logCommunication } from "@/lib/communications-log";
import { logger } from "@/lib/logger";
import { getGmailAccessToken } from "./oauth";
import { parseMessage, type GmailRawMessage, type ParsedMessage } from "./parse";

// Pulls the connected mailbox into communications_log (read-only Gmail scope).
// First run lists the last 30 days; later runs read users.history since the
// stored history_id. external_id = Gmail message id makes every run idempotent.
//
// Kept: mail in INBOX or SENT that is not spam/trash/draft, not in the
// promotions/social/forums/updates tabs, not bulk or automated. Every address
// on the mailbox's domain is the business itself: inbound mail from one is kept
// only when its Reply-To is outside the domain (a website form relay), and
// Nick's sent mail is kept only when a recipient is a client or has emailed in.

const API = "https://gmail.googleapis.com/gmail/v1/users/me";
const EXCLUDE =
  "-in:spam -in:trash -in:drafts -category:promotions -category:social -category:forums -category:updates";
const FIRST_RUN_QUERY = `newer_than:30d ${EXCLUDE}`;
const FALLBACK_QUERY = `newer_than:2d ${EXCLUDE}`;
const PAGE_SIZE = 100;
const MAX_PAGES = 20; // 2000 messages
const TRUNCATED_DETAIL = "More mail is waiting; the next sync continues.";
const SKIP_LABELS = [
  "SPAM",
  "TRASH",
  "DRAFT",
  "CATEGORY_PROMOTIONS",
  "CATEGORY_SOCIAL",
  "CATEGORY_FORUMS",
  "CATEGORY_UPDATES",
];
const KEEP_LABELS = ["INBOX", "SENT"];

export interface SyncResult {
  logged: number;
  skipped: number;
}

export interface SyncDeps {
  fetch?: typeof fetch;
}

class GmailHttpError extends Error {
  constructor(readonly status: number) {
    super(`gmail_http_${status}`);
  }
}

async function gmailGet<T>(f: typeof fetch, token: string, path: string): Promise<T> {
  const res = await f(`${API}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new GmailHttpError(res.status);
  return (await res.json()) as T;
}

async function listRecentIds(
  f: typeof fetch,
  token: string,
  q: string,
): Promise<{ ids: string[]; truncated: boolean }> {
  const ids: string[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const params = new URLSearchParams({ q, maxResults: String(PAGE_SIZE) });
    if (pageToken) params.set("pageToken", pageToken);
    const json = await gmailGet<{ messages?: { id: string }[]; nextPageToken?: string }>(
      f,
      token,
      `/messages?${params}`,
    );
    for (const m of json.messages ?? []) ids.push(m.id);
    pageToken = json.nextPageToken;
    if (!pageToken) break;
  }
  return { ids, truncated: !!pageToken };
}

/** Message ids added since startHistoryId, plus the new history id. */
async function listHistoryIds(
  f: typeof fetch,
  token: string,
  startHistoryId: string,
): Promise<{ ids: string[]; historyId: string | null; truncated: boolean }> {
  const ids = new Set<string>();
  let historyId: string | null = null;
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const params = new URLSearchParams({ startHistoryId, historyTypes: "messageAdded" });
    if (pageToken) params.set("pageToken", pageToken);
    const json = await gmailGet<{
      history?: { messagesAdded?: { message: { id: string } }[] }[];
      historyId?: string;
      nextPageToken?: string;
    }>(f, token, `/history?${params}`);
    for (const h of json.history ?? []) {
      for (const added of h.messagesAdded ?? []) ids.add(added.message.id);
    }
    historyId = json.historyId ?? historyId;
    pageToken = json.nextPageToken;
    if (!pageToken) break;
  }
  return { ids: [...ids], historyId, truncated: !!pageToken };
}

/** The business address the mail was sent to: first on the mailbox's domain in To, Cc, then Delivered-To. */
function recipientAlias(
  msg: { to: string[]; cc: string[]; deliveredTo: string[] },
  mailbox: string,
): string {
  const domain = mailbox.slice(mailbox.indexOf("@"));
  return [...msg.to, ...msg.cc, ...msg.deliveredTo].find((a) => a.endsWith(domain)) ?? mailbox;
}

function worthKeeping(msg: ParsedMessage): boolean {
  return (
    !msg.automated &&
    !msg.bulk &&
    !msg.labels.some((l) => SKIP_LABELS.includes(l)) &&
    msg.labels.some((l) => KEEP_LABELS.includes(l))
  );
}

async function ownerUserFor(accountId: string, connectedBy: string | null): Promise<string | null> {
  const rows = await query<{ id: string }>(
    `SELECT id FROM users WHERE account_id = $1 AND role = 'owner' ORDER BY created_at`,
    [accountId],
  );
  if (rows.length <= 1) return rows[0]?.id ?? null;
  return rows.find((r) => r.id === connectedBy)?.id ?? rows[0].id;
}

async function markSynced(
  accountId: string,
  userId: string,
  historyId: string | null,
  detail: string | null,
): Promise<void> {
  await withDbSession({ userId, accountId, role: "owner" }, (client) =>
    client.query(
      `UPDATE integration_settings
          SET status = 'connected', status_detail = $3, last_checked_at = now(),
              config = CASE WHEN $2::text IS NULL THEN config
                       ELSE jsonb_set(config, '{history_id}', to_jsonb($2::text)) END
        WHERE account_id = $1 AND provider = 'gmail'`,
      [accountId, historyId, detail],
    ),
  );
}

async function markFailed(accountId: string, userId: string, detail: string): Promise<void> {
  await withDbSession({ userId, accountId, role: "owner" }, (client) =>
    client.query(
      `UPDATE integration_settings
          SET status = 'error', status_detail = $2, last_checked_at = now()
        WHERE account_id = $1 AND provider = 'gmail'`,
      [accountId, detail],
    ),
  );
}

/**
 * Sync new mail for the account's Gmail row. Never throws: failures set the
 * row to status 'error' and the run reports what it managed to log.
 */
export async function syncGmail(accountId: string, deps: SyncDeps = {}): Promise<SyncResult> {
  const f = deps.fetch ?? fetch;
  const result: SyncResult = { logged: 0, skipped: 0 };
  let ownerUserId: string | null = null;
  try {
    const owner = await getOwnerContext();
    if (owner.accountId !== accountId) return result;
    ownerUserId = owner.userId;

    const auth = await getGmailAccessToken(accountId);
    if (!auth) return result; // not connected, or the refresh failed (row already marked)

    const stored = await withDbSession(
      { userId: owner.userId, accountId, role: "owner" },
      async (client) => {
        const { rows } = await client.query<{
          config: { history_id?: string | null; connected_by?: string | null } | null;
        }>(`SELECT config FROM integration_settings WHERE account_id = $1 AND provider = 'gmail'`, [
          accountId,
        ]);
        return rows[0]?.config ?? {};
      },
    );

    let ids: string[];
    let nextHistoryId: string | null;
    let truncated = false;
    const startHistoryId = stored.history_id ?? null;
    const fullListing = async (q: string) => {
      const profile = await gmailGet<{ historyId?: string }>(f, auth.accessToken, "/profile");
      const listed = await listRecentIds(f, auth.accessToken, q);
      return { ...listed, historyId: profile.historyId ?? null };
    };
    if (!startHistoryId) {
      ({ ids, historyId: nextHistoryId, truncated } = await fullListing(FIRST_RUN_QUERY));
    } else {
      try {
        ({ ids, historyId: nextHistoryId, truncated } = await listHistoryIds(
          f,
          auth.accessToken,
          startHistoryId,
        ));
        // Pages remain: keep the old id so the next run continues from here.
        if (truncated) nextHistoryId = null;
      } catch (error) {
        if (!(error instanceof GmailHttpError) || error.status !== 404) throw error;
        ({ ids, historyId: nextHistoryId, truncated } = await fullListing(FALLBACK_QUERY));
      }
    }
    if (truncated) logger.warn("gmail sync hit its page cap", { messages: ids.length });

    const initiator = await ownerUserFor(accountId, stored.connected_by ?? null);
    const mailbox = auth.email.toLowerCase();
    const domain = mailbox.slice(mailbox.indexOf("@"));
    const isSelf = (address: string) => address.endsWith(domain);
    const clientFor = (email: string) =>
      withDbSession({ userId: owner.userId, accountId, role: "owner" }, (client) =>
        findClientByContact(client, accountId, { email }),
      );

    // Fetch everything first, then log oldest first, so a reply in the same
    // batch sees the inbound mail it answers. Only a message that is gone (404)
    // or unreadable is skipped; any other failure aborts the run before the
    // history id is saved, and the next run retries (logging is idempotent).
    const fetched: ParsedMessage[] = [];
    for (const id of ids) {
      let raw: GmailRawMessage;
      try {
        raw = await gmailGet<GmailRawMessage>(f, auth.accessToken, `/messages/${id}?format=full`);
      } catch (error) {
        if (error instanceof GmailHttpError && error.status === 404) {
          result.skipped++; // deleted before we got to it
          continue;
        }
        throw error;
      }
      try {
        fetched.push(parseMessage(raw));
      } catch {
        result.skipped++;
        logger.warn("gmail message could not be parsed", { id });
      }
    }
    fetched.sort((a, b) => a.date.getTime() - b.date.getTime());

    for (const msg of fetched) {
      if (!worthKeeping(msg)) {
        result.skipped++;
        continue;
      }
      const outbound = msg.labels.includes("SENT");
      let counterpart: string | null = null;
      let clientId: string | null = null;
      if (outbound) {
        // A client first, else someone who has emailed in; never self or a stranger.
        const recipients = [...new Set([...msg.to, ...msg.cc])].filter((a) => !isSelf(a));
        for (const a of recipients) {
          clientId = await clientFor(a);
          if (clientId) {
            counterpart = a;
            break;
          }
        }
        if (!counterpart) {
          for (const a of recipients) {
            if (await hasRecentInbound(accountId, a)) {
              counterpart = a;
              break;
            }
          }
        }
      } else {
        const sender = isSelf(msg.from)
          ? msg.replyTo && !isSelf(msg.replyTo)
            ? msg.replyTo // a form relayed through one of the business's own addresses
            : null
          : msg.from || null;
        counterpart = sender;
        if (sender) clientId = await clientFor(sender);
      }
      if (!counterpart) {
        result.skipped++;
        continue;
      }

      const logId = await logCommunication({
        accountId,
        channel: "email",
        direction: outbound ? "outbound" : "inbound",
        outcome: outbound ? "sent" : "received",
        clientId,
        bodyPreview: (msg.text || msg.subject).replace(/\u0000/g, "") || null,
        initiatedBy: outbound ? initiator : null,
        externalId: msg.messageId,
        occurredAt: msg.date,
        counterpartAddress: counterpart,
        threadRef: msg.threadId,
        recipientAddress: outbound ? null : recipientAlias(msg, mailbox),
      });
      if (logId) result.logged++;
      else result.skipped++;
    }

    await markSynced(accountId, owner.userId, nextHistoryId, truncated ? TRUNCATED_DETAIL : null);
    logger.info("gmail sync complete", { ...result });
  } catch (error) {
    const status = error instanceof GmailHttpError ? ` (HTTP ${error.status})` : "";
    logger.error("gmail sync failed", error);
    if (ownerUserId) {
      try {
        await markFailed(accountId, ownerUserId, `Gmail sync failed${status}. Will retry.`);
      } catch (markError) {
        logger.error("gmail sync could not record failure", markError);
      }
    }
  }
  return result;
}
