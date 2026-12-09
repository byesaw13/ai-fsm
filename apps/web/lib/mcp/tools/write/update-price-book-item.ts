import { z } from "zod";
import { ToolUserError, type ApprovalSummary, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE, money, NEEDS_APPROVAL } from "../shared";
import { callRoute } from "./call-route";
import { withReadOnlySession } from "../../read-session";
import { priceBookPatchError } from "../../../pricing/price-book-patch";
import { priceBookRevision } from "../../../approvals/revision";

const inputShape = {
  id: z.string().uuid().describe("Price-book service UUID (from search_price_book)"),
  name: z.string().optional(),
  description: z.string().nullable().optional().describe("Customer-facing description"),
  notes: z.string().nullable().optional().describe("Internal notes"),
  price_min_cents: z.number().int().optional(),
  price_max_cents: z.number().int().nullable().optional().describe("null = open-ended"),
  default_price_cents: z.number().int().nullable().optional(),
  add_on_price_cents: z.number().int().nullable().optional(),
  default_labor_hours: z.number().nullable().optional(),
  labor_hours_low: z.number().nullable().optional(),
  labor_hours_typical: z.number().nullable().optional(),
  labor_hours_high: z.number().nullable().optional(),
  scope_description: z.string().nullable().optional(),
  excluded_items: z.string().nullable().optional(),
  is_active: z.boolean().optional(),
};
const schema = z.object(inputShape);
const NOT_FOUND = "Price-book item not found";

/** The service row, or a not-found ToolUserError. price_book is global: no account filter. */
async function current(ctx: Session, id: string): Promise<Record<string, unknown>> {
  const row = await withReadOnlySession(ctx, async (exec) => {
    const { rows } = await exec.query<Record<string, unknown>>(
      `SELECT * FROM price_book WHERE id = $1`,
      [id],
    );
    return rows[0];
  });
  if (!row) throw new ToolUserError(NOT_FOUND);
  return row;
}

function display(field: string, v: unknown): string {
  if (v == null) return "none";
  if (field.endsWith("_cents")) return money(Number(v)).formatted;
  if (field.includes("hours")) return `${Number(v)} h`;
  if (typeof v === "boolean") return v ? "yes" : "no";
  const s = String(v);
  return `"${s.length > 40 ? s.slice(0, 39) + "…" : s}"`;
}

function same(a: unknown, b: unknown): boolean {
  if (a == null || b == null) return a == null && b == null;
  if (typeof b === "number") return Number(a) === b;
  return a === b;
}

export async function summarize(ctx: Session, input: unknown): Promise<ApprovalSummary> {
  const { id, ...patch } = schema.parse(input);
  const old = await current(ctx, id);
  const invalid = priceBookPatchError(old, patch);
  if (invalid) throw new ToolUserError(invalid);
  const changes = Object.entries(patch)
    .filter(([f, v]) => v !== undefined && !same(old[f], v))
    .map(([f, v]) => `${f.replace(/_cents$/, "").replace(/_/g, " ")} ${display(f, old[f])} → ${display(f, v)}`);
  if (changes.length === 0) throw new ToolUserError("No change: those are already the current values");
  return {
    title: `Change price-book item ${old.code ?? old.name}`.slice(0, 60),
    body: changes.join(" · "),
    entity_type: "price_book",
    entity_id: id,
  };
}

export async function readRevision(ctx: Session, input: unknown): Promise<string | null> {
  const { id } = schema.parse(input);
  const revision = await withReadOnlySession(ctx, (exec) => priceBookRevision(exec, id));
  if (revision === undefined) throw new ToolUserError(NOT_FOUND);
  return revision;
}

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { id, ...body } = schema.parse(input);
  const { json } = await callRoute(ctx, "PATCH", `/api/v1/price-book/${id}`, body, { expectedRevision: ctx.approvedRevision });
  return { item: (json as { data: unknown }).data };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "update_price_book_item",
  title: "Update price-book service",
  description:
    "Change a service in the price book (name, descriptions, price range and defaults, labor hours, active) through ai-fsm's price-book route, which validates it and writes the audit log. " +
    NEEDS_APPROVAL,
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["PATCH /api/v1/price-book/:id"],
  risk: "pricing",
  summarize,
  readRevision,
  run,
};

export default tool;
