/**
 * Integration, end to end: Nick's call and text to a new lead (an unknown
 * number that texted in before) from the phone app, and a back-dated Gmail
 * message, all written after the reader's cursor passed their real time, still
 * reach events_since with the right comm block, byPerson and real time.
 *
 * Tier 3. Skipped unless TEST_DATABASE_URL is set. Gmail/Google HTTP is stubbed.
 * Waits out events_since's 10 s settle window, so it takes ~11 s.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";

const RUN = !!process.env.TEST_DATABASE_URL;

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgres://unused";
  process.env.AUTH_SECRET = "integration-auth-secret-at-least-32-chars!!";
  process.env.GOOGLE_OAUTH_CLIENT_ID = "client-id";
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = "client-secret";
  process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
});

import { ingestCall, ingestOwnText } from "@/lib/phone-app/ingest";
import { syncGmail } from "@/lib/gmail/sync";
import { encryptJson } from "@/lib/crypto";
import { _setWriter } from "@/lib/logger";
import { run as eventsSince } from "../tools/events-since";

const MAILBOX = "nicolasgaron@mydovetails.com";
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");

type Comm = { channel: string; direction: string; byPerson: boolean; counterpart: string | null; clientId: string | null };
type FeedEvent = { id: string; kind: string; occurredAt: string; at: string; summary: string; comm?: Comm };

describe.skipIf(!RUN)("conversation feed end to end", () => {
  const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const tag = `cfeed${Date.now()}`;
  const digits = `207${String(Date.now()).slice(-7)}`;
  const lead = `${tag}@lead.test`;
  let accountId: string;
  let ownerId: string;
  let restoreWriter: (() => void) | null = null;

  beforeAll(async () => {
    const { rows } = await admin.query(
      `SELECT id, account_id FROM users WHERE role = 'owner' ORDER BY created_at LIMIT 1`,
    );
    ownerId = rows[0].id;
    accountId = rows[0].account_id;
    await admin.query(`DELETE FROM integration_settings WHERE provider = 'gmail'`);
    restoreWriter = _setWriter(() => {});
  });

  afterAll(async () => {
    restoreWriter?.();
    vi.unstubAllGlobals();
    await admin.query(`DELETE FROM communications_log WHERE counterpart_address IN ($1, $2)`, [digits, lead]);
    await admin.query(`DELETE FROM integration_settings WHERE provider = 'gmail'`);
    await admin.end();
  });

  it("delivers late-written calls, texts and email with byPerson and the real time", { timeout: 40_000 }, async () => {
    const ctx = { userId: ownerId, accountId, role: "owner" as const, traceId: "t" };

    // The lead texted in three days ago (not a client).
    await admin.query(
      `INSERT INTO communications_log (account_id, channel, direction, outcome, counterpart_address, body_preview, created_at, logged_at)
       VALUES ($1, 'sms', 'inbound', 'received', $2, 'Can you fix my gate?', now() - interval '3 days', now() - interval '3 days')`,
      [accountId, digits],
    );

    // The reader starts now.
    const start = (await eventsSince(admin as never, ctx, {})) as { cursor: string };

    // Then the phone uploads Nick's call and text from an hour ago...
    const callAt = new Date(Date.now() - 60 * 60_000);
    const textAt = new Date(Date.now() - 50 * 60_000);
    expect(
      await ingestCall(accountId, ownerId, {
        id: `${tag}-call`, phone: `+1${digits}`, direction: "outbound", result: "answered", startedAt: callAt, durationSeconds: 90,
      }),
    ).toBe("logged");
    expect(
      await ingestOwnText(accountId, ownerId, { id: `${tag}-text`, phone: digits, body: "Tuesday at 9 works?", sentAt: textAt }),
    ).toBe("logged");

    // ...and Gmail delivers a day-old email from a new lead.
    const mailAt = new Date(Date.now() - 24 * 60 * 60_000);
    await admin.query(
      `INSERT INTO integration_settings (account_id, provider, enabled, environment, config, secrets, status)
       VALUES ($1, 'gmail', true, 'production', $2, $3, 'connected')`,
      [accountId, JSON.stringify({ email: MAILBOX, history_id: null, connected_by: ownerId }), encryptJson({ refresh_token: "1//r" })],
    );
    const mailId = `${tag}-mail`;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = String(input);
        if (url.includes("oauth2.googleapis.com/token")) return new Response(JSON.stringify({ access_token: "ya29.x" }), { status: 200 });
        if (url.endsWith("/profile")) return new Response(JSON.stringify({ emailAddress: MAILBOX, historyId: "1" }), { status: 200 });
        if (url.includes("/messages?")) return new Response(JSON.stringify({ messages: [{ id: mailId }] }), { status: 200 });
        if (url.includes(`/messages/${mailId}?`)) {
          return new Response(
            JSON.stringify({
              id: mailId,
              threadId: `${tag}-thr`,
              labelIds: ["INBOX"],
              internalDate: String(mailAt.getTime()),
              payload: {
                mimeType: "text/plain",
                headers: [{ name: "From", value: `Lee <${lead}>` }, { name: "To", value: MAILBOX }, { name: "Subject", value: "Quote" }],
                body: { data: b64("Could you quote a deck repair?") },
              },
            }),
            { status: 200 },
          );
        }
        return new Response("{}", { status: 404 });
      }),
    );
    expect(await syncGmail(accountId)).toEqual({ logged: 1, skipped: 0 });

    // Wait out the settle window, then read on from the cursor.
    await new Promise((r) => setTimeout(r, 11_000));
    const page = (await eventsSince(admin as never, ctx, { cursor: start.cursor, limit: 200 })) as { events: FeedEvent[] };
    const mine = page.events.filter((e) => e.comm && (e.comm.counterpart === digits || e.comm.counterpart === lead));

    expect(mine.map((e) => e.kind)).toEqual(["call_out", "text_out", "email_in"]);
    const [call, text, mail] = mine;
    expect(call.comm).toMatchObject({ channel: "phone", direction: "outbound", byPerson: true, counterpart: digits, clientId: null });
    expect(text.comm).toMatchObject({ channel: "sms", direction: "outbound", byPerson: true, counterpart: digits, clientId: null });
    expect(mail.comm).toMatchObject({ channel: "email", direction: "inbound", byPerson: false, counterpart: lead, clientId: null });
    expect(Date.parse(call.at)).toBe(callAt.getTime());
    expect(Date.parse(text.at)).toBe(textAt.getTime());
    expect(Date.parse(mail.at)).toBe(mailAt.getTime());
    // occurredAt is the write time (the cursor key), after the real time.
    expect(Date.parse(mail.occurredAt)).toBeGreaterThan(Date.parse(mail.at));
    // The lead's earlier text came before the cursor.
    expect(page.events.some((e) => e.summary.includes("Can you fix my gate?"))).toBe(false);
  });
});
