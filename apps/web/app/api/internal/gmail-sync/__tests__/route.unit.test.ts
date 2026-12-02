import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { mockQuery, mockSync } = vi.hoisted(() => {
  process.env.LOCATION_INTERNAL_KEY = "test-internal-key";
  return { mockQuery: vi.fn(), mockSync: vi.fn() };
});
vi.mock("@/lib/db", () => ({ query: (...a: unknown[]) => mockQuery(...a) }));
vi.mock("@/lib/gmail/sync", () => ({ syncGmail: (...a: unknown[]) => mockSync(...a) }));

import { POST } from "../route";

const req = (key?: string) =>
  new NextRequest("http://x/api/internal/gmail-sync", {
    method: "POST",
    headers: key ? { "x-api-key": key } : {},
  });

describe("POST /api/internal/gmail-sync", () => {
  it("401 without the key and does not sync", async () => {
    expect((await POST(req())).status).toBe(401);
    expect((await POST(req("wrong"))).status).toBe(401);
    expect(mockSync).not.toHaveBeenCalled();
  });

  it("syncs each enabled gmail account and returns the counts", async () => {
    mockQuery.mockResolvedValue([{ account_id: "a1" }, { account_id: "a2" }]);
    mockSync.mockResolvedValueOnce({ logged: 2, skipped: 1 }).mockResolvedValueOnce({ logged: 1, skipped: 0 });
    const res = await POST(req("test-internal-key"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, accounts: 2, logged: 3, skipped: 1 });
    expect(mockSync).toHaveBeenCalledWith("a1");
  });
});
