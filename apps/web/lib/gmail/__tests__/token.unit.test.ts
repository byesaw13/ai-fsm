import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockOwner, mockSession, mockDecrypt } = vi.hoisted(() => ({
  mockOwner: vi.fn(),
  mockSession: vi.fn(),
  mockDecrypt: vi.fn(),
}));

vi.mock("@/lib/env", () => ({
  getEnv: () => ({ GOOGLE_OAUTH_CLIENT_ID: "cid", GOOGLE_OAUTH_CLIENT_SECRET: "csec", AUTH_SECRET: "x".repeat(40) }),
}));
vi.mock("@/lib/db/phone", () => ({ getOwnerContext: () => mockOwner() }));
vi.mock("@/lib/crypto", () => ({
  decryptJson: (...a: unknown[]) => mockDecrypt(...a),
  encryptJson: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  withDbSession: (_s: unknown, fn: (c: unknown) => unknown) => mockSession(fn),
}));

import { getGmailAccessToken } from "../oauth";

const ACCOUNT = "acct-1";
const dbRow = (over: Record<string, unknown> = {}) => ({
  enabled: true,
  config: { email: "nicolasgaron@mydovetails.com", history_id: null, connected_by: "u1" },
  secrets: Buffer.from("x"),
  status: "connected",
  status_detail: null,
  last_checked_at: null,
  ...over,
});

let updates: unknown[][];
function useRow(row: ReturnType<typeof dbRow> | null) {
  mockSession.mockImplementation(async (fn: (c: unknown) => unknown) =>
    fn({
      query: async (sql: string, params: unknown[]) => {
        if (sql.trim().startsWith("UPDATE")) {
          updates.push(params);
          return { rows: [] };
        }
        return { rows: row ? [row] : [] };
      },
    }),
  );
}

describe("getGmailAccessToken", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    updates = [];
    mockOwner.mockResolvedValue({ accountId: ACCOUNT, userId: "u1" });
    mockDecrypt.mockReturnValue({ refresh_token: "1//r" });
  });

  it("is null when there is no row", async () => {
    useRow(null);
    expect(await getGmailAccessToken(ACCOUNT)).toBeNull();
  });

  it("is null when the row is disconnected", async () => {
    useRow(dbRow({ status: "disconnected" }));
    expect(await getGmailAccessToken(ACCOUNT)).toBeNull();
  });

  it("is null when the account is not the owner account", async () => {
    useRow(dbRow());
    expect(await getGmailAccessToken("other")).toBeNull();
  });

  it("is null when the row has no mailbox email", async () => {
    useRow(dbRow({ config: { history_id: null } }));
    expect(await getGmailAccessToken(ACCOUNT)).toBeNull();
  });

  it("returns the access token and mailbox on success", async () => {
    useRow(dbRow());
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ access_token: "ya29" }), { status: 200 })));
    expect(await getGmailAccessToken(ACCOUNT)).toEqual({
      accessToken: "ya29",
      email: "nicolasgaron@mydovetails.com",
    });
  });

  it("marks the row error on invalid_grant and returns null", async () => {
    useRow(dbRow());
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 })),
    );
    expect(await getGmailAccessToken(ACCOUNT)).toBeNull();
    expect(updates).toHaveLength(1);
    expect(updates[0][1]).toBe("Google access was revoked. Reconnect Gmail.");
  });
});
