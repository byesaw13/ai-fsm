import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const APP_ID = "0a12810a-98ee-49aa-9cb2-404a35afc8ac";
const { session, revokeConnectedApp } = vi.hoisted(() => ({
  session: { current: null as null | { userId: string; accountId: string; role: string; client?: string } },
  revokeConnectedApp: vi.fn(async () => true),
}));

vi.mock("@/lib/auth/session", () => ({ getSession: async () => session.current }));
vi.mock("@/lib/auth/service-token", () => ({ resolveInternalSession: async () => null }));
vi.mock("@/lib/mcp/oauth/store", () => ({ revokeConnectedApp }));

import { DELETE } from "../route";

const del = () =>
  DELETE(new NextRequest(`http://localhost/api/v1/settings/connected-apps/${APP_ID}`, { method: "DELETE" }));

describe("DELETE /api/v1/settings/connected-apps/[id]", () => {
  beforeEach(() => revokeConnectedApp.mockClear());

  it("is owner only", async () => {
    session.current = null;
    expect((await del()).status).toBe(401);
    for (const role of ["admin", "tech"]) {
      session.current = { userId: "u", accountId: "a", role };
      expect((await del()).status).toBe(403);
    }
    expect(revokeConnectedApp).not.toHaveBeenCalled();
  });

  it("refuses an MCP caller session even with role owner", async () => {
    session.current = { userId: "u", accountId: "a", role: "owner", client: "dovetails-os" };
    expect((await del()).status).toBe(403);
    expect(revokeConnectedApp).not.toHaveBeenCalled();
  });

  it("revokes the app for the owner", async () => {
    session.current = { userId: "u", accountId: "a", role: "owner" };
    const res = await del();
    expect(res.status).toBe(200);
    expect(revokeConnectedApp).toHaveBeenCalledWith(expect.objectContaining({ accountId: "a", role: "owner" }), APP_ID);
  });

  it("404s an unknown or other-account app", async () => {
    session.current = { userId: "u", accountId: "a", role: "owner" };
    revokeConnectedApp.mockResolvedValueOnce(false);
    expect((await del()).status).toBe(404);
  });
});
