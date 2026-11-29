import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callInternalApi } from "../../internal-api";
import { clientOf } from "./client-name";
import { lineItemInput } from "./line-item";
import { currentEstimateVersion } from "./estimate-version";

const inputShape = {
  estimate_id: z.string().uuid().describe("Draft estimate UUID"),
  line_items: z.array(lineItemInput).describe("The full new set of lines; replaces the current ones"),
  tax_rate: z.number().optional().describe("Percent, 0-100 (omitted = 0, as in the estimate form)"),
  updated_at: z
    .string()
    .optional()
    .describe("The estimate's updated_at you read; a newer edit makes this fail instead of overwriting it. Omitted = the current version."),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { estimate_id, line_items, tax_rate, updated_at } = schema.parse(input);
  const client = clientOf(ctx);
  const version = updated_at ?? (await currentEstimateVersion(client, estimate_id, ctx.traceId));
  const { json } = await callInternalApi(
    client,
    "PATCH",
    `/api/v1/estimates/${estimate_id}`,
    { line_items, updated_at: version, ...(tax_rate !== undefined ? { tax_rate } : {}) },
    { traceId: ctx.traceId },
  );
  return { estimate_id, ...(json as object) };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "update_estimate_lines",
  title: "Update estimate lines",
  description:
    "Replace a draft estimate's line items through ai-fsm's estimate route, which recomputes totals, margin and deposit and writes the audit log. Sent, approved or declined estimates are refused. Nothing is sent to the customer.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["GET /api/v1/estimates/:id", "PATCH /api/v1/estimates/:id"],
  run,
};

export default tool;
