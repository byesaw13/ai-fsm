import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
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
  "list_work_orders",
  "get_work_order",
  "list_change_orders",
  "search_everything",
  "get_vehicle_history",
  "list_approval_requests",
  "get_approval_status",
  "list_commitments",
  "list_jobs",
  "list_property_notes",
  "list_booking_requests",
  "get_booking_request",
  "get_estimate",
  "list_invoices",
  "list_expenses",
  "get_expense",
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
  "create_client",
  "create_property",
  "update_client",
  "create_job",
  "update_job",
  "change_job_status",
  "archive_job",
  "merge_jobs",
  "create_booking_request",
  "update_booking_request",
  "convert_booking_request",
  "quick_book",
  "update_estimate",
  "change_estimate_status",
  "record_customer_decision",
  "send_estimate",
  "create_job_from_estimate",
  "set_estimate_travel",
  "delete_estimate",
  "update_property",
  "manage_property_contact",
  "create_invoice",
  "create_deposit_invoice",
  "create_progress_invoice",
  "update_invoice",
  "manage_invoice_lines",
  "add_labor_from_time",
  "add_materials_from_expenses",
  "link_expenses_to_invoice",
  "set_invoice_labor_rate",
  "change_invoice_status",
  "create_square_payment_link",
  "record_payment",
  "send_invoice",
  "delete_invoice",
  "delete_payment",
  "create_expense",
  "update_expense",
  "set_expense_lines",
  "delete_expense",
  "create_work_order",
  "update_work_order",
  "complete_work_order",
  "split_work_order",
  "delete_work_order",
  "set_work_order_task_outcome",
  "create_change_order",
  "update_change_order",
  "manage_job_materials",
  "link_expenses_to_job",
  "send_customer_report",
  "delete_job",
  "delete_client",
  "reassign_visit",
  "reply_to_customer",
  "send_billing_text",
];

const EXPECTED_PUSH = ["notify_owner"];

describe("tool registry", () => {
  it("exposes exactly the thirty-five read tools, sixty-six write tools and notify_owner", () => {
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

  it("no tool can turn marketing consent on: only the customer does (TASK-273)", () => {
    for (const t of [...readTools, ...writeTools]) {
      expect(Object.keys(t.inputShape), t.name).not.toContain("marketing_consent");
    }
  });

  it("only an approval-gated customer_send tool targets a route that sends to a customer", () => {
    for (const t of writeTools) {
      expect(t.routes.length).toBeGreaterThan(0);
      for (const route of t.routes) {
        expect(route).toMatch(/^(GET|POST|PUT|PATCH|DELETE) \/api\/v1\//);
        if (t.risk !== "customer_send") {
          expect(route, `${t.name} -> ${route}`).not.toMatch(/send|sms|email|portal|outbox|customer-report/);
        }
      }
    }
    expect(writeTools.filter((t) => t.risk === "customer_send").map((t) => t.name).sort()).toEqual(["reply_to_customer", "send_billing_text", "send_customer_report", "send_estimate", "send_invoice"]);
    expect(CUSTOMER_SEND_PATH.test("/api/v1/estimates/x/send")).toBe(true);
    expect(CUSTOMER_SEND_PATH.test("/api/v1/jobs/x/customer-report")).toBe(true);
    expect(CUSTOMER_SEND_PATH.test("/api/v1/clients/x/sms")).toBe(true);
    for (const t of readTools) {
      for (const route of t.routes ?? []) expect(route).toMatch(/^GET \/api\/v1\//);
    }
  });

  it("every tool's routes exist under app/api/v1 and export that method", () => {
    const appDir = join(__dirname, "../../../../app");
    for (const t of [...readTools, ...writeTools]) {
      for (const route of t.routes ?? []) {
        const [method, path] = route.split(" ");
        const file = join(appDir, path.replace(/:([A-Za-z]+)/g, "[$1]"), "route.ts");
        expect(existsSync(file), `${t.name}: ${route} -> ${file}`).toBe(true);
        expect(readFileSync(file, "utf8"), `${t.name}: ${route}`).toMatch(
          new RegExp(`export (const|async function) ${method}\\b`),
        );
      }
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
