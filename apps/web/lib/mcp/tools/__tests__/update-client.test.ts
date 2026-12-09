import { beforeEach, describe, expect, it, vi } from "vitest";

const { callRoute } = vi.hoisted(() => ({ callRoute: vi.fn() }));
vi.mock("../write/call-route", () => ({ callRoute }));

import updateClient from "../write/update-client";

const ctx = { userId: "u", accountId: "a", role: "owner", traceId: "t", client: "claude" } as const;
const ID = "11111111-1111-4111-8111-111111111111";
const KAREN = { id: ID, name: "Karen Cronin", email: null, company_name: "eXp Realty", relationship_type: "realtor", notes: "Prefers texts" };

describe("update_client", () => {
  beforeEach(() => callRoute.mockReset());

  it("patches only fields that differ, appends notes, and reports from/to", async () => {
    callRoute
      .mockResolvedValueOnce({ json: { data: KAREN } })
      .mockResolvedValueOnce({
        json: { data: { ...KAREN, email: "karen@example.test", company_name: "The Modern Group, eXp Realty", notes: "Prefers texts\nNH license 079469" } },
      });
    const out = (await updateClient.run(ctx as any, {
      client_id: ID,
      email: "karen@example.test",
      company_name: "The Modern Group, eXp Realty",
      client_type: "realtor",
      name: "Karen Cronin",
      add_to_notes: "NH license 079469",
    })) as any;
    expect(callRoute.mock.calls[0].slice(1)).toEqual(["GET", `/api/v1/clients/${ID}`]);
    expect(callRoute.mock.calls[1].slice(1)).toEqual([
      "PATCH",
      `/api/v1/clients/${ID}`,
      { email: "karen@example.test", company_name: "The Modern Group, eXp Realty", append_notes: "NH license 079469" },
    ]);
    expect(out.changed).toEqual([
      { field: "company_name", from: "eXp Realty", to: "The Modern Group, eXp Realty" },
      { field: "email", from: null, to: "karen@example.test" },
      { field: "notes", added: "NH license 079469" },
    ]);
  });

  it("maps homeowner to standard", async () => {
    callRoute
      .mockResolvedValueOnce({ json: { data: KAREN } })
      .mockResolvedValueOnce({ json: { data: { ...KAREN, relationship_type: "standard" } } });
    const out = (await updateClient.run(ctx as any, { client_id: ID, client_type: "homeowner" })) as any;
    expect(callRoute.mock.calls[1][3]).toEqual({ relationship_type: "standard" });
    expect(out.changed).toEqual([{ field: "client_type", from: "realtor", to: "homeowner" }]);
  });

  it("makes no call when nothing changes", async () => {
    callRoute.mockResolvedValueOnce({ json: { data: KAREN } });
    const out = (await updateClient.run(ctx as any, { client_id: ID, company_name: "eXp Realty" })) as any;
    expect(out.changed).toEqual([]);
    expect(callRoute).toHaveBeenCalledTimes(1);
  });

  it("refuses blanking a field; a route refusal (notes too long) comes back as an error", async () => {
    await expect(updateClient.run(ctx as any, { client_id: ID, email: "" })).rejects.toThrow();
    callRoute
      .mockResolvedValueOnce({ json: { data: KAREN } })
      .mockRejectedValueOnce(new Error("Notes would pass 5000 characters"));
    await expect(updateClient.run(ctx as any, { client_id: ID, add_to_notes: "more" })).rejects.toThrow(/5000/);
  });

  it("has no travel or pricing inputs", () => {
    expect(Object.keys(updateClient.inputShape)).not.toEqual(expect.arrayContaining(["travel_rule"]));
    for (const k of Object.keys(updateClient.inputShape)) expect(k).not.toMatch(/travel|mileage|minimum|rate/);
  });
});
