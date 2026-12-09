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
  it("comes only from the session (set by the approval executor), never from call options", async () => {
    calls.length = 0;
    await callRoute(base, "POST", "/api/v1/x");
    await callRoute({ ...base, allowCustomerSend: true }, "POST", "/api/v1/x");
    // Not part of the options type; a cast caller still cannot turn it on or off.
    await callRoute(base, "POST", "/api/v1/x", undefined, { allowCustomerSend: true } as never);
    await callRoute({ ...base, allowCustomerSend: true }, "POST", "/api/v1/x", undefined, { allowCustomerSend: false } as never);
    expect(calls.map((c) => c.opts.allowCustomerSend)).toEqual([undefined, true, undefined, true]);
  });
});
