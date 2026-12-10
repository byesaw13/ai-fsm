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

const APPROVAL_TOOLS = ["list_approval_requests", "get_approval_status", "approve_request", "deny_request", "list_commitments", "create_commitment"];
const RISKY_SUFFIX =
  "Needs the owner's approval: this files a request and pings the owner's phone; nothing happens until they approve. Before calling, tell the owner exactly who and what it affects.";

describe("visibleTools", () => {
  it("keeps the DovetailsOS list exactly as today", () => {
    expect(DOS_CLIENT).toBe("dovetails-os");
    expect(visibleTools("dovetails-os").map((t) => t.name)).toEqual(DOS_TOOLS);
  });

  it("shows other clients every non-hidden tool (including notify_owner), plus every DOS-hidden tool", () => {
    const names = visibleTools("claude").map((t) => t.name);
    expect(names).toContain("notify_owner");
    expect(names).toHaveLength(100);
    expect(names).toEqual(expect.arrayContaining(APPROVAL_TOOLS));
    for (const t of tools.filter((t) => t.hiddenFrom?.includes("dovetails-os"))) expect(names).toContain(t.name);
    for (const t of tools.filter((t) => t.kind !== "push")) {
      if (!t.hiddenFrom?.includes("claude")) expect(names).toContain(t.name);
    }
    expect(visibleTools(undefined).every((t) => t.kind !== "push")).toBe(true);
  });

  it("approval tools are hidden from DovetailsOS; the pricing tools need approval", () => {
    const dos = visibleTools("dovetails-os").map((t) => t.name);
    for (const name of APPROVAL_TOOLS) {
      expect(dos).not.toContain(name);
      expect(tools.find((t) => t.name === name)?.hiddenFrom).toEqual(["dovetails-os"]);
    }
    for (const name of ["update_pricing_setting", "update_price_book_item"]) {
      const t = tools.find((x) => x.name === name);
      expect(t?.kind === "write" && t.risk).toBe("pricing");
      expect(t?.kind === "write" && typeof t.readRevision).toBe("function");
    }
    const approve = tools.find((t) => t.name === "approve_request");
    expect(approve?.description).toBe(
      "Approve a waiting request with the 6-digit code from the owner's phone notification. Only the owner has the code; never guess or reuse one.",
    );
  });

  it("write tools are destructive and risky tools can summarize", () => {
    for (const t of tools) {
      if (t.kind === "write") {
        expect(t.annotations.destructiveHint).toBe(true);
        if (t.risk) {
          expect(typeof t.summarize).toBe("function");
          expect(t.description.endsWith(" " + RISKY_SUFFIX)).toBe(true);
        }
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
