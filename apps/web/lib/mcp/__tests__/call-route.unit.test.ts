import { describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as Array<{ opts: { allowCustomerSend?: boolean } }>);
vi.mock("../internal-api", () => ({
  callInternalApi: async (_c: string, _m: string, _p: string, _b: unknown, opts: { allowCustomerSend?: boolean }) => {
    calls.push({ opts });
    return { status: 200, json: {} };
  },
}));

import { callRoute } from "../tools/write/call-route";

const base = { userId: "u", accountId: "a", role: "owner" as const, traceId: "t", client: "claude" };

describe("callRoute allowCustomerSend", () => {
  it("is off for an ordinary session and on only when the session or opts set it", async () => {
    calls.length = 0;
    await callRoute(base, "POST", "/api/v1/x");
    await callRoute({ ...base, allowCustomerSend: true }, "POST", "/api/v1/x");
    await callRoute(base, "POST", "/api/v1/x", undefined, { allowCustomerSend: true });
    await callRoute({ ...base, allowCustomerSend: true }, "POST", "/api/v1/x", undefined, { allowCustomerSend: false });
    expect(calls.map((c) => c.opts.allowCustomerSend)).toEqual([undefined, true, true, false]);
  });
});
