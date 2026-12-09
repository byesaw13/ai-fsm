import { afterEach, describe, expect, it, vi } from "vitest";

const { resolveServiceOwner } = vi.hoisted(() => ({
  resolveServiceOwner: vi.fn(async () => ({ userId: "u1", accountId: "acct-1", role: "owner", traceId: "t" })),
}));
vi.mock("../../auth/service-token", () => ({
  resolveServiceOwner,
  INTERNAL_SECRET_HEADER: "x-ai-fsm-internal",
  internalApiSecret: () => "per-process-secret",
}));

import { DOS_CLIENT, visibleTools } from "../server";
import { tools } from "../tools";
import { callInternalApi } from "../internal-api";

const DOS_TOOLS = [
  "search_clients", "get_client_summary", "get_invoice_status", "list_unpaid_invoices", "list_open_estimates",
  "get_job_summary", "get_recent_payments", "get_daily_operations_log", "get_property_history", "list_visits",
  "get_visit", "search_price_book", "search_materials_price_book", "get_pricing_settings",
  "get_client_communications", "price_estimate", "events_since", "search_job_outcomes", "draft_estimate",
  "create_draft_estimate", "update_estimate_lines", "set_owner_adjustment", "book_visit",
  "update_pricing_setting", "update_price_book_item", "add_note", "notify_owner",
];

describe("visibleTools", () => {
  it("keeps the DovetailsOS list exactly as today", () => {
    expect(DOS_CLIENT).toBe("dovetails-os");
    expect(visibleTools("dovetails-os").map((t) => t.name)).toEqual(DOS_TOOLS);
  });

  it("shows other clients every non-hidden tool (no push tool until Task 9), plus every DOS-hidden tool", () => {
    const names = visibleTools("claude").map((t) => t.name);
    expect(names).not.toContain("notify_owner"); // Task 9 widens its clients
    expect(names).toHaveLength(26);
    for (const t of tools.filter((t) => t.hiddenFrom?.includes("dovetails-os"))) expect(names).toContain(t.name);
    for (const t of tools.filter((t) => t.kind !== "push")) {
      if (!t.hiddenFrom?.includes("claude")) expect(names).toContain(t.name);
    }
    expect(visibleTools(undefined).every((t) => t.kind !== "push")).toBe(true);
  });

  it("write tools are destructive and risky tools can summarize", () => {
    for (const t of tools) {
      if (t.kind === "write") {
        expect(t.annotations.destructiveHint).toBe(true);
        if (t.risk) expect(typeof t.summarize).toBe("function");
      }
    }
  });
});

describe("callInternalApi customer-send gate", () => {
  afterEach(() => vi.unstubAllGlobals());
  const OPTS = { traceId: "t-1", accountId: "acct-1" };
  const path = "/api/v1/invoices/x/send";

  it("rejects a send path unless allowCustomerSend", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: 1 })));
    await expect(callInternalApi("claude", "POST", path, {}, OPTS)).rejects.toThrow(/not allowed/);
    const out = await callInternalApi("claude", "POST", path, {}, { ...OPTS, allowCustomerSend: true });
    expect(out.status).toBe(200);
  });

  it("still rejects a non-api path with the flag", async () => {
    await expect(
      callInternalApi("claude", "DELETE", "/other/send", {}, { ...OPTS, allowCustomerSend: true }),
    ).rejects.toThrow(/not allowed/);
  });
});
