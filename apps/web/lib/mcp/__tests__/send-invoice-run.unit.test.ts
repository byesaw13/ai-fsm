import { describe, expect, it, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ readError: null as Error | null }));
vi.mock("../tools/write/call-route", () => ({
  callRoute: async () => ({ status: 200, json: { sentTo: "pat@example.com", isPaid: false } }),
}));
vi.mock("../tools/write/invoice-common", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../tools/write/invoice-common")>()),
  readInvoice: async (_ctx: unknown, id: string) => {
    if (h.readError) throw h.readError;
    return { id, invoice_number: "INV-1", status: "sent", total: { cents: 100 }, sent_at: "2026-12-08T00:00:00Z", updated_at: "2026-12-08T00:00:00Z" };
  },
}));

import { run } from "../tools/write/send-invoice";

const ctx = { userId: "u", accountId: "a", role: "owner" as const, traceId: "t", client: "claude", allowCustomerSend: true };
const ID = "6f1c2b0e-1d2a-4c3b-9a8d-7e6f5a4b3c2d";

describe("send_invoice run", () => {
  beforeEach(() => {
    h.readError = null;
  });

  it("returns the re-read invoice after a send", async () => {
    const out = (await run(ctx, { invoice_id: ID })) as any;
    expect(out).toMatchObject({ sent: true, sent_to: "pat@example.com", paid_receipt: false, invoice: { id: ID, status: "sent" } });
  });

  it("a failed re-read after a successful send still reports sent (never a failed request)", async () => {
    h.readError = new Error("db down");
    const out = (await run(ctx, { invoice_id: ID })) as any;
    expect(out).toEqual({ sent: true, sent_to: "pat@example.com", paid_receipt: false, invoice: { id: ID } });
  });
});
