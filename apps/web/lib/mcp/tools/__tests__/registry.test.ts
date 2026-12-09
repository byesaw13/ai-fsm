import { describe, it, expect } from "vitest";
import { z } from "zod";
import { pushTools, readTools, tools, writeTools } from "../index";
import { CUSTOMER_SEND_PATH } from "../../internal-api";

const EXPECTED = [
  "get_client_summary",
  "search_clients",
  "get_invoice_status",
  "list_unpaid_invoices",
  "list_open_estimates",
  "get_job_summary",
  "get_recent_payments",
  "get_daily_operations_log",
  "get_property_history",
  "list_visits",
  "get_visit",
  "search_price_book",
  "search_materials_price_book",
  "get_pricing_settings",
  "get_client_communications",
  "price_estimate",
  "events_since",
  "search_job_outcomes",
  "draft_estimate",
  "list_approval_requests",
  "get_approval_status",
  "list_commitments",
];

const EXPECTED_WRITE = [
  "create_draft_estimate",
  "update_estimate_lines",
  "set_owner_adjustment",
  "book_visit",
  "update_pricing_setting",
  "update_price_book_item",
  "add_note",
  "approve_request",
  "deny_request",
  "create_commitment",
];

const EXPECTED_PUSH = ["notify_owner"];

describe("tool registry", () => {
  it("exposes exactly the twenty-two read tools, ten write tools and notify_owner", () => {
    expect(readTools.map((t) => t.name).sort()).toEqual([...EXPECTED].sort());
    expect(writeTools.map((t) => t.name).sort()).toEqual([...EXPECTED_WRITE].sort());
    expect(pushTools.map((t) => t.name)).toEqual(EXPECTED_PUSH);
    expect(tools.length).toBe(EXPECTED.length + EXPECTED_WRITE.length + EXPECTED_PUSH.length);
  });

  it("read tools are readOnlyHint, write tools destructiveHint", () => {
    for (const t of readTools) expect(t.annotations).toEqual({ readOnlyHint: true });
    for (const t of writeTools) {
      expect(t.kind).toBe("write");
      expect(t.annotations).toEqual({ destructiveHint: true });
    }
  });

  it("notify_owner is neither destructive nor idempotent and is limited to the dovetails-os and claude clients", () => {
    expect(pushTools[0].annotations).toEqual({ destructiveHint: false, idempotentHint: false });
    expect(pushTools[0].clients).toEqual(["dovetails-os", "claude"]);
  });

  it("no write tool targets a route that sends to a customer", () => {
    for (const t of writeTools) {
      expect(t.routes.length).toBeGreaterThan(0);
      for (const route of t.routes) {
        expect(route).toMatch(/^(GET|POST|PATCH) \/api\/v1\//);
        expect(route, `${t.name} -> ${route}`).not.toMatch(/send|sms|email|portal|outbox/);
      }
    }
    expect(CUSTOMER_SEND_PATH.test("/api/v1/estimates/x/send")).toBe(true);
    for (const t of readTools) {
      for (const route of t.routes ?? []) expect(route).toMatch(/^GET \/api\/v1\//);
    }
  });

  it("every tool has unique name, description, and a valid zod input shape", () => {
    const names = new Set<string>();
    for (const t of tools) {
      expect(t.name).toMatch(/^[a-z_]+$/);
      expect(names.has(t.name)).toBe(false);
      names.add(t.name);
      expect(t.description.length).toBeGreaterThan(10);
      // inputShape must build a valid zod object
      expect(() => z.object(t.inputShape)).not.toThrow();
    }
  });
});
