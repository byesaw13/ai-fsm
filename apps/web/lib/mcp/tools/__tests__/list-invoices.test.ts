import { describe, expect, it } from "vitest";
import { run } from "../list-invoices";
import { compactTotals } from "../write/invoice-common";
import { makeExec, TEST_SESSION } from "./helpers";

describe("list_invoices balance", () => {
  it("credits the deposit: a $1,000 final invoice with $300 deposit credit and no payments owes $700", async () => {
    const { exec, calls } = makeExec([
      {
        match: /FROM invoices/,
        rows: [{
          id: "i1", invoice_number: "INV-1", status: "sent", invoice_kind: "final",
          total_cents: 100000, paid_cents: 0, deposit_cents: 30000,
          due_date: null, sent_at: null, client_id: "c1", client_name: "A", job_id: null, updated_at: "x",
        }],
      },
    ]);
    const r = (await run(exec, TEST_SESSION, {})) as { invoices: Array<{ balance: { cents: number } }> };
    expect(calls[0].text).toMatch(/deposit_cents/);
    expect(r.invoices[0].balance.cents).toBe(70000);
  });

  it("never shows a negative balance", async () => {
    const { exec } = makeExec([
      {
        match: /FROM invoices/,
        rows: [{
          id: "i1", invoice_number: "INV-1", status: "paid", invoice_kind: "final",
          total_cents: 100000, paid_cents: 80000, deposit_cents: 30000,
          due_date: null, sent_at: null, client_id: "c1", client_name: "A", job_id: null, updated_at: "x",
        }],
      },
    ]);
    const r = (await run(exec, TEST_SESSION, {})) as { invoices: Array<{ balance: { cents: number } }> };
    expect(r.invoices[0].balance.cents).toBe(0);
  });
});

describe("compactTotals balance", () => {
  it("is what is still owed: total − deposit credit − payments (routes' balance_cents is total − deposit)", () => {
    const t = compactTotals({ subtotal_cents: 100000, tax_cents: 0, total_cents: 100000, paid_cents: 20000, balance_cents: 70000 });
    expect(t?.balance.cents).toBe(50000);
  });
});
