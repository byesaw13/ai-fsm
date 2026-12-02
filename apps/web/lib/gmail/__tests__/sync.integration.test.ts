/**
 * Integration: syncGmail pulls Gmail into communications_log.
 * Tier 3. Skipped unless TEST_DATABASE_URL is set. Gmail/Google HTTP is stubbed.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";

const RUN = !!process.env.TEST_DATABASE_URL;

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgres://unused";
  process.env.AUTH_SECRET = "integration-auth-secret-at-least-32-chars!!";
  process.env.GOOGLE_OAUTH_CLIENT_ID = "client-id";
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = "client-secret";
  process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
});

import { syncGmail } from "../sync";
import { encryptJson } from "@/lib/crypto";
import { _setWriter } from "@/lib/logger";

const MAILBOX = "nicolasgaron@mydovetails.com";
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");

interface FakeMsg {
  id: string;
  from: string;
  to: string;
  labels?: string[];
  extra?: Record<string, string>;
  text?: string;
  threadId?: string;
  /** ISO time; defaults to 2026-12-01T14:00:00Z. */
  date?: string;
  /** Gmail returns something parseMessage cannot read. */
  malformed?: boolean;
}

function toRaw(m: FakeMsg) {
  if (m.malformed) return { id: m.id, threadId: "th-bad", payload: { headers: [{ name: null, value: "x" }] } };
  const headers = {
    From: m.from,
    To: m.to,
    Subject: "Subj",
    "Delivered-To": MAILBOX,
    ...m.extra,
  };
  return {
    id: m.id,
    threadId: m.threadId ?? `th-${m.id}`,
    labelIds: m.labels ?? ["INBOX"],
    internalDate: String(Date.parse(m.date ?? "2026-12-01T14:00:00Z")),
    payload: {
      mimeType: "multipart/alternative",
      headers: Object.entries(headers).map(([name, value]) => ({ name, value })),
      parts: [{ mimeType: "text/plain", body: { data: b64(m.text ?? "body text") } }],
    },
  };
}

describe.skipIf(!RUN)("syncGmail", () => {
  const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const tag = `gsync${Date.now()}`;
  let accountId: string;
  let ownerId: string;
  let clientId: string;
  let calls: string[];
  let messages: Record<string, FakeMsg>;
  let listIds: string[];
  let historyIds: string[];
  let historyStatus: number;
  let failIds: string[];
  let moreListPages: boolean;
  let moreHistoryPages: boolean;
  let tokenStatus: number;
  const clientEmail = `${tag}@client.test`;

  const stub = () =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = String(input);
        calls.push(url);
        if (url.includes("oauth2.googleapis.com/token")) {
          return tokenStatus === 200
            ? new Response(JSON.stringify({ access_token: "ya29.x" }), { status: 200 })
            : new Response(JSON.stringify({ error: "boom" }), { status: tokenStatus });
        }
        if (url.endsWith("/profile")) {
          return new Response(JSON.stringify({ emailAddress: MAILBOX, historyId: "500" }), { status: 200 });
        }
        if (url.includes("/history?")) {
          if (historyStatus !== 200) return new Response("{}", { status: historyStatus });
          return new Response(
            JSON.stringify({
              historyId: "600",
              ...(moreHistoryPages ? { nextPageToken: "more" } : {}),
              history: [{ messagesAdded: historyIds.map((id) => ({ message: { id } })) }],
            }),
            { status: 200 },
          );
        }
        if (url.includes("/messages?")) {
          return new Response(JSON.stringify({
              messages: listIds.map((id) => ({ id })),
              ...(moreListPages ? { nextPageToken: "more" } : {}),
            }), { status: 200 });
        }
        if (failIds.some((id) => url.includes(`/messages/${id}?`))) return new Response("{}", { status: 500 });
        const m = /\/messages\/([^?]+)\?format=full/.exec(url);
        if (m && messages[m[1]]) return new Response(JSON.stringify(toRaw(messages[m[1]])), { status: 200 });
        return new Response("{}", { status: 404 });
      }),
    );

  const setRow = (historyId: string | null) =>
    admin.query(
      `INSERT INTO integration_settings (account_id, provider, enabled, environment, config, secrets, status)
       VALUES ($1, 'gmail', true, 'production', $2, $3, 'connected')
       ON CONFLICT (account_id, provider) DO UPDATE
         SET enabled = true, config = EXCLUDED.config, secrets = EXCLUDED.secrets, status = 'connected', status_detail = NULL`,
      [
        accountId,
        JSON.stringify({ email: MAILBOX, history_id: historyId, connected_by: ownerId }),
        encryptJson({ refresh_token: "1//refresh" }),
      ],
    );
  const row = async () =>
    (await admin.query(`SELECT * FROM integration_settings WHERE provider = 'gmail'`)).rows[0];
  const logs = async () =>
    (
      await admin.query(
        `SELECT * FROM communications_log WHERE external_id LIKE $1 ORDER BY external_id`,
        [`${tag}%`],
      )
    ).rows;
  const msg = (suffix: string, m: Omit<FakeMsg, "id">): FakeMsg => ({ id: `${tag}-${suffix}`, ...m });
  const add = (...ms: FakeMsg[]) => ms.forEach((m) => (messages[m.id] = m));

  beforeAll(async () => {
    const { rows } = await admin.query(
      `SELECT id, account_id FROM users WHERE role = 'owner' ORDER BY created_at LIMIT 1`,
    );
    ownerId = rows[0].id;
    accountId = rows[0].account_id;
    const c = await admin.query(
      `INSERT INTO clients (account_id, name, email) VALUES ($1, 'Gsync Client', $2) RETURNING id`,
      [accountId, clientEmail],
    );
    clientId = c.rows[0].id;
    await admin.query(`DELETE FROM integration_settings WHERE provider = 'gmail'`);
  });
  let restoreWriter: (() => void) | null = null;
  beforeEach(() => {
    restoreWriter = _setWriter(() => {});
    calls = [];
    messages = {};
    listIds = [];
    historyIds = [];
    historyStatus = 200;
    failIds = [];
    moreListPages = false;
    moreHistoryPages = false;
    tokenStatus = 200;
    stub();
  });
  afterEach(async () => {
    restoreWriter?.();
    vi.unstubAllGlobals();
    await admin.query(`DELETE FROM communications_log WHERE external_id LIKE $1`, [`${tag}%`]);
    await admin.query(`DELETE FROM integration_settings WHERE provider = 'gmail'`);
  });
  afterAll(async () => {
    await admin.query(`DELETE FROM clients WHERE id = $1`, [clientId]);
    await admin.end();
  });

  it("first run lists 30 days, logs inbound mail from a client and stores the mailbox historyId", async () => {
    await setRow(null);
    const m = msg("in", { from: `Pat <${clientEmail}>`, to: MAILBOX, threadId: "thr-1" });
    add(m);
    listIds = [m.id];
    const result = await syncGmail(accountId);
    expect(result).toEqual({ logged: 1, skipped: 0 });
    const listUrl = decodeURIComponent(calls.find((u) => u.includes("/messages?")) ?? "").replace(/\+/g, " ");
    expect(listUrl).toContain(
      "q=newer_than:30d -in:spam -in:trash -in:drafts -category:promotions -category:social -category:forums -category:updates",
    );
    const [r] = await logs();
    expect(r).toMatchObject({
      channel: "email",
      direction: "inbound",
      outcome: "received",
      client_id: clientId,
      counterpart_address: clientEmail,
      thread_ref: "thr-1",
      recipient_address: MAILBOX,
    });
    const cfg = (await row()).config;
    expect(cfg.history_id).toBe("500");
    expect(cfg.email).toBe(MAILBOX);
    expect((await row()).status).toBe("connected");
    expect((await row()).last_checked_at).not.toBeNull();
  });

  it("later runs use history.list and store the new history id", async () => {
    await setRow("400");
    const m = msg("h", { from: clientEmail, to: MAILBOX });
    add(m);
    historyIds = [m.id];
    expect(await syncGmail(accountId)).toEqual({ logged: 1, skipped: 0 });
    expect(calls.some((u) => u.includes("/history?") && u.includes("startHistoryId=400"))).toBe(true);
    expect(calls.some((u) => u.includes("/messages?"))).toBe(false);
    expect((await row()).config.history_id).toBe("600");
  });

  it("falls back to a 2-day listing when the history id expired (404)", async () => {
    await setRow("1");
    historyStatus = 404;
    const m = msg("fb", { from: clientEmail, to: MAILBOX });
    add(m);
    listIds = [m.id];
    expect(await syncGmail(accountId)).toEqual({ logged: 1, skipped: 0 });
    const listUrl = decodeURIComponent(calls.find((u) => u.includes("/messages?")) ?? "").replace(/\+/g, " ");
    expect(listUrl).toContain("q=newer_than:2d -in:spam -in:trash -in:drafts");
    expect((await row()).config.history_id).toBe("500");
  });

  it("logs mail Nick sent as outbound/sent by the owner, counterpart is the first To", async () => {
    await setRow(null);
    const m = msg("out", {
      from: MAILBOX,
      to: `${clientEmail}, other@x.test`,
      labels: ["SENT"],
    });
    add(m);
    listIds = [m.id];
    await syncGmail(accountId);
    const [r] = await logs();
    expect(r).toMatchObject({
      direction: "outbound",
      outcome: "sent",
      initiated_by: ownerId,
      counterpart_address: clientEmail,
      client_id: clientId,
    });
  });

  it("skips automated and bulk mail", async () => {
    await setRow(null);
    const a = msg("auto", { from: MAILBOX, to: clientEmail, labels: ["SENT"], extra: { "X-Dovetails-Automated": "1" } });
    const b = msg("bulk", { from: "news@shop.test", to: MAILBOX, extra: { "List-Unsubscribe": "<mailto:x@y.test>" } });
    const c = msg("nr", { from: "noreply@shop.test", to: MAILBOX });
    add(a, b, c);
    listIds = [a.id, b.id, c.id];
    expect(await syncGmail(accountId)).toEqual({ logged: 0, skipped: 3 });
    expect(await logs()).toHaveLength(0);
  });

  it("syncing the same message twice leaves one row", async () => {
    await setRow(null);
    const m = msg("dup", { from: clientEmail, to: MAILBOX });
    add(m);
    listIds = [m.id];
    await syncGmail(accountId);
    await setRow(null); // second pass re-lists the same message
    const second = await syncGmail(accountId);
    expect(second).toEqual({ logged: 0, skipped: 1 });
    expect(await logs()).toHaveLength(1);
  });

  it("logs an unknown sender with client_id null", async () => {
    await setRow(null);
    const m = msg("unk", { from: "stranger@nowhere.test", to: MAILBOX });
    add(m);
    listIds = [m.id];
    expect(await syncGmail(accountId)).toEqual({ logged: 1, skipped: 0 });
    const [r] = await logs();
    expect(r.client_id).toBeNull();
    expect(r.counterpart_address).toBe("stranger@nowhere.test");
  });

  it("does not log mail with no customer on either side (Nick to himself)", async () => {
    await setRow(null);
    const m = msg("self", { from: MAILBOX, to: MAILBOX, labels: ["SENT", "INBOX"] });
    add(m);
    listIds = [m.id];
    expect(await syncGmail(accountId)).toEqual({ logged: 0, skipped: 1 });
    expect(await logs()).toHaveLength(0);
  });

  it("recipient_address is the business alias from To, not just Delivered-To", async () => {
    await setRow(null);
    const m = msg("alias", { from: clientEmail, to: "hello@mydovetails.com" });
    add(m);
    listIds = [m.id];
    await syncGmail(accountId);
    const [r] = await logs();
    expect(r.recipient_address).toBe("hello@mydovetails.com");
  });

  it("a page-cap hit warns and sets status_detail, and still stores the mailbox history id", async () => {
    await setRow(null);
    const m = msg("cap", { from: clientEmail, to: MAILBOX });
    add(m);
    listIds = [m.id];
    moreListPages = true;
    const lines: string[] = [];
    const restore = _setWriter((l) => lines.push(l));
    await syncGmail(accountId);
    restore();
    expect(lines.some((l) => l.includes("gmail sync hit its page cap"))).toBe(true);
    const r = await row();
    expect(r.status).toBe("connected");
    expect(r.status_detail).toContain("More mail is waiting");
    expect(r.config.history_id).toBe("500");
  });

  it("a history walk with pages pending keeps the old history id", async () => {
    await setRow("400");
    const m = msg("hp", { from: clientEmail, to: MAILBOX });
    add(m);
    historyIds = [m.id];
    moreHistoryPages = true;
    await syncGmail(accountId);
    const r = await row();
    expect(r.config.history_id).toBe("400");
    expect(r.status_detail).toContain("More mail is waiting");
    expect(await logs()).toHaveLength(1);
  });

  it("a message that fails to load (5xx) aborts the run without advancing the history id", async () => {
    await setRow("400");
    const bad = msg("bad", { from: clientEmail, to: MAILBOX });
    const good = msg("good", { from: clientEmail, to: MAILBOX });
    add(bad, good);
    historyIds = [bad.id, good.id];
    failIds = [bad.id];
    await syncGmail(accountId);
    const r = await row();
    expect(r.status).toBe("error");
    expect(r.config.history_id).toBe("400");
    // The next run retries it; logging is idempotent on the message id.
    failIds = [];
    expect(await syncGmail(accountId)).toEqual({ logged: 2, skipped: 0 });
    expect((await row()).config.history_id).toBe("600");
  });

  it("a message that is gone (404) or cannot be parsed is skipped and the run advances", async () => {
    await setRow("400");
    const gone = `${tag}-gone`;
    const broken = msg("broken", { from: clientEmail, to: MAILBOX, malformed: true });
    const good = msg("good2", { from: clientEmail, to: MAILBOX, text: "hi\u0000there" });
    add(broken, good);
    historyIds = [gone, broken.id, good.id];
    expect(await syncGmail(accountId)).toEqual({ logged: 1, skipped: 2 });
    const r = await row();
    expect(r.status).toBe("connected");
    expect(r.config.history_id).toBe("600");
    const [l] = await logs();
    expect(l.external_id).toBe(good.id);
    expect(l.body_preview).toBe("hithere");
  });

  it("skips promotions, social, forums and updates mail on the history path", async () => {
    await setRow("400");
    const ms = ["CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "CATEGORY_FORUMS", "CATEGORY_UPDATES"].map((label, i) =>
      msg(`cat${i}`, { from: clientEmail, to: MAILBOX, labels: ["INBOX", label] }),
    );
    add(...ms);
    historyIds = ms.map((m) => m.id);
    expect(await syncGmail(accountId)).toEqual({ logged: 0, skipped: 4 });
  });

  it("keeps only mail in the inbox or sent", async () => {
    await setRow("400");
    const archived = msg("arch", { from: clientEmail, to: MAILBOX, labels: ["CATEGORY_PERSONAL"] });
    const chat = msg("chat", { from: clientEmail, to: MAILBOX, labels: ["CHAT"] });
    add(archived, chat);
    historyIds = [archived.id, chat.id];
    expect(await syncGmail(accountId)).toEqual({ logged: 0, skipped: 2 });
  });

  it("does not log mail Nick sends to someone who is neither a client nor wrote in", async () => {
    await setRow(null);
    const m = msg("outx", { from: MAILBOX, to: "friend@personal.test", labels: ["SENT"] });
    add(m);
    listIds = [m.id];
    expect(await syncGmail(accountId)).toEqual({ logged: 0, skipped: 1 });
  });

  it("logs mail Nick sends to someone who emailed in before, and picks them over other recipients", async () => {
    await setRow(null);
    const lead = `${tag}-lead@lead.test`;
    const first = msg("lead-in", { from: lead, to: MAILBOX, date: "2026-12-01T13:00:00Z" });
    const reply = msg("lead-out", { from: MAILBOX, to: `friend@personal.test, ${lead}`, labels: ["SENT"] });
    add(first, reply);
    listIds = [reply.id, first.id]; // Gmail lists newest first
    expect(await syncGmail(accountId)).toEqual({ logged: 2, skipped: 0 });
    const out = (await logs()).find((r) => r.external_id === reply.id);
    expect(out).toMatchObject({ direction: "outbound", counterpart_address: lead, client_id: null });
  });

  it("treats every address on the mailbox's domain as self", async () => {
    await setRow(null);
    const alias = msg("alias-self", { from: "hello@mydovetails.com", to: MAILBOX });
    add(alias);
    listIds = [alias.id];
    expect(await syncGmail(accountId)).toEqual({ logged: 0, skipped: 1 });
  });

  it("a form relay from an alias with an outside Reply-To is logged from the Reply-To", async () => {
    await setRow(null);
    const form = msg("form", {
      from: "hello@mydovetails.com",
      to: MAILBOX,
      extra: { "Reply-To": "Kim Lead <Kim@Lead.test>" },
    });
    const inside = msg("form2", {
      from: "hello@mydovetails.com",
      to: MAILBOX,
      extra: { "Reply-To": "office@mydovetails.com" },
    });
    add(form, inside);
    listIds = [form.id, inside.id];
    expect(await syncGmail(accountId)).toEqual({ logged: 1, skipped: 1 });
    const [r] = await logs();
    expect(r).toMatchObject({ direction: "inbound", counterpart_address: "kim@lead.test" });
  });

  it("Nick's mail to his own alias is not logged", async () => {
    await setRow(null);
    const m = msg("toalias", { from: MAILBOX, to: "hello@mydovetails.com", labels: ["SENT"] });
    add(m);
    listIds = [m.id];
    expect(await syncGmail(accountId)).toEqual({ logged: 0, skipped: 1 });
  });

  it("a refused token refresh marks the row error, does not throw, keeps history id", async () => {
    await setRow("400");
    tokenStatus = 401;
    await expect(syncGmail(accountId)).resolves.toEqual({ logged: 0, skipped: 0 });
    const r = await row();
    expect(r.status).toBe("error");
    expect(r.status_detail).toBeTruthy();
    expect(r.config.history_id).toBe("400");
  });

  it("a Gmail API failure marks the row error without advancing the history id", async () => {
    await setRow("400");
    historyStatus = 500;
    await expect(syncGmail(accountId)).resolves.toEqual({ logged: 0, skipped: 0 });
    const r = await row();
    expect(r.status).toBe("error");
    expect(r.status_detail).toContain("500");
    expect(r.config.history_id).toBe("400");
  });
});
