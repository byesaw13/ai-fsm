import { beforeEach, describe, expect, it, vi } from "vitest";

const { callRoute } = vi.hoisted(() => ({ callRoute: vi.fn() }));
vi.mock("../write/call-route", () => ({ callRoute }));

import createClient, { clientNotes } from "../write/create-client";
import createProperty, { sameAddress, sameProperty } from "../write/create-property";
import { ToolUserError } from "../types";

const ctx = { userId: "u", accountId: "a", role: "owner", traceId: "t", client: "claude" } as const;
const CLIENT = "11111111-1111-4111-8111-111111111111";

describe("create_client", () => {
  beforeEach(() => callRoute.mockReset());

  it("posts a realtor with extra phones in the notes", async () => {
    callRoute.mockResolvedValue({
      json: { data: { id: "c1", name: "Karen Cronin", relationship_type: "realtor", phone: "6035550100", email: null, company_name: "Keller" } },
    });
    const out = await createClient.run(ctx as any, {
      name: "Karen Cronin",
      client_type: "realtor",
      company_name: "Keller",
      phone: "603-555-0100",
      other_phones: ["978-555-0101"],
      notes: "Prefers texts",
    });
    expect(callRoute).toHaveBeenCalledWith(ctx, "POST", "/api/v1/clients", {
      name: "Karen Cronin",
      company_name: "Keller",
      email: undefined,
      phone: "603-555-0100",
      notes: "Prefers texts\nOther phones: 978-555-0101",
      relationship_type: "realtor",
    });
    expect(out).toMatchObject({ client_id: "c1", client_type: "realtor", already_existed: false });
  });

  it("homeowner is the default and maps to standard", async () => {
    callRoute.mockResolvedValue({ json: { data: { id: "c2", name: "Pat", relationship_type: "standard" } } });
    const out = await createClient.run(ctx as any, { name: "Pat" });
    expect(callRoute.mock.calls[0][3]).toMatchObject({ relationship_type: "standard" });
    expect(out).toMatchObject({ client_type: "homeowner" });
  });

  it("reports an existing customer with the same phone or email and says nothing changed", async () => {
    callRoute.mockResolvedValue({ json: { data: { id: "c3", name: "Karen", relationship_type: "standard" }, matched: true } });
    const out = (await createClient.run(ctx as any, { name: "Karen C", phone: "6035550100", client_type: "realtor" })) as any;
    expect(out.already_existed).toBe(true);
    expect(out.client_id).toBe("c3");
    expect(out.note).toMatch(/already on file/);
  });

  it("clientNotes keeps notes and phones, or nothing", () => {
    expect(clientNotes(undefined, undefined)).toBeUndefined();
    expect(clientNotes(undefined, ["1", "2"])).toBe("Other phones: 1, 2");
  });

  it("is hidden from DovetailsOS and needs no approval", () => {
    expect(createClient.hiddenFrom).toEqual(["dovetails-os"]);
    expect((createClient as any).risk).toBeUndefined();
  });
});

describe("create_property", () => {
  beforeEach(() => callRoute.mockReset());

  it("creates the property, then the customer's role and an outside owner", async () => {
    callRoute
      .mockResolvedValueOnce({ json: { data: [{ id: "p0", address: "3 Greystone Rd" }] } })
      .mockResolvedValueOnce({ json: { data: { id: "p1", address: "30 Kendall Pond Rd #52", city: "Derry" } } })
      .mockResolvedValueOnce({ json: { data: { id: "pc1", role: "realtor" } } })
      .mockResolvedValueOnce({ json: { data: { id: "pc2", role: "owner" } } });
    const out = (await createProperty.run(ctx as any, {
      client_id: CLIENT,
      client_role: "realtor",
      address: "30 Kendall Pond Rd #52",
      city: "Derry",
      state: "NH",
      owner_name: "Seller Name",
    })) as any;
    expect(callRoute.mock.calls[0].slice(1, 3)).toEqual(["GET", `/api/v1/properties?client_id=${CLIENT}&limit=200`]);
    expect(callRoute.mock.calls[1].slice(1)).toEqual([
      "POST",
      "/api/v1/properties",
      { client_id: CLIENT, name: undefined, address: "30 Kendall Pond Rd #52", city: "Derry", state: "NH", zip: undefined, notes: undefined },
    ]);
    expect(callRoute.mock.calls[2].slice(1)).toEqual(["POST", "/api/v1/properties/p1/contacts", { client_id: CLIENT, role: "realtor" }]);
    expect(callRoute.mock.calls[3].slice(1)).toEqual([
      "POST",
      "/api/v1/properties/p1/contacts",
      { external_name: "Seller Name", external_phone: undefined, external_email: undefined, role: "owner" },
    ]);
    expect(out).toMatchObject({
      property_id: "p1",
      already_existed: false,
      contacts: [
        { contact_id: "pc1", role: "realtor", name: "customer" },
        { contact_id: "pc2", role: "owner", name: "Seller Name" },
      ],
    });
  });

  it("returns the customer's existing property at the same address instead of a second one", async () => {
    callRoute.mockResolvedValueOnce({ json: { data: [{ id: "p9", address: "30 Kendall Pond  #52", city: "Derry" }] } });
    const out = (await createProperty.run(ctx as any, { client_id: CLIENT, address: "30 kendall pond #52" })) as any;
    expect(out).toMatchObject({ property_id: "p9", already_existed: true });
    expect(callRoute).toHaveBeenCalledTimes(1);
  });

  it("says the property exists when its contact fails to save", async () => {
    callRoute
      .mockResolvedValueOnce({ json: { data: [] } })
      .mockResolvedValueOnce({ json: { data: { id: "p2", address: "1 Main" } } })
      .mockRejectedValueOnce(new Error("This person already has that role on the property"));
    await expect(createProperty.run(ctx as any, { client_id: CLIENT, address: "1 Main" })).rejects.toThrow(ToolUserError);
  });

  it("refuses an owner name when the customer is the owner, and owner contact details without a name", async () => {
    await expect(
      createProperty.run(ctx as any, { client_id: CLIENT, address: "1 Main", owner_name: "Someone" }),
    ).rejects.toThrow(/owner_name/);
    await expect(
      createProperty.run(ctx as any, { client_id: CLIENT, client_role: "realtor", address: "1 Main", owner_phone: "1" }),
    ).rejects.toThrow(/need owner_name/);
    expect(callRoute).not.toHaveBeenCalled();
  });

  it("the same street in a different town is a different property", async () => {
    callRoute
      .mockResolvedValueOnce({ json: { data: [{ id: "salem", address: "10 Main St", city: "Salem" }] } })
      .mockResolvedValueOnce({ json: { data: { id: "derry", address: "10 Main St", city: "Derry" } } })
      .mockResolvedValueOnce({ json: { data: { id: "pc", role: "owner" } } });
    const out = (await createProperty.run(ctx as any, { client_id: CLIENT, address: "10 Main St", city: "Derry" })) as any;
    expect(out).toMatchObject({ property_id: "derry", already_existed: false });
    expect(sameProperty({ address: "10 Main St", city: "Salem", zip: null }, { address: "10 main st", city: " salem ", zip: "03079" })).toBe(true);
    expect(sameProperty({ address: "10 Main St", state: "NH" }, { address: "10 Main St", state: "MA" })).toBe(false);
  });

  it("sameAddress ignores case, punctuation and spacing", () => {
    expect(sameAddress("30 Kendall Pond Rd. #52", "30 kendall pond rd 52")).toBe(true);
    expect(sameAddress("30 Kendall Pond Rd #52", "30 Kendall Pond Rd #53")).toBe(false);
  });
});
