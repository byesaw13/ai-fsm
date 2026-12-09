import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";
import { INVOICE_GET, readInvoice } from "./invoice-common";

const inputShape = {
  job_id: z.string().uuid().describe("Job UUID; the job must have an approved estimate and no final invoice yet"),
  amount_cents: z.number().int().positive().optional().describe("Amount to bill now; default one third of the estimate total"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { job_id, ...body } = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", `/api/v1/jobs/${job_id}/progress-invoice`, body);
  return { invoice: await readInvoice(ctx, (json as { invoice_id: string }).invoice_id) };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "create_progress_invoice",
  title: "Create progress invoice",
  description:
    "Create a draft progress invoice for a long job with an approved estimate, through ai-fsm's progress-invoice route. The amount is capped at what is left after deposits and earlier progress invoices; the final invoice credits it. Nothing goes to the customer.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["POST /api/v1/jobs/:id/progress-invoice", INVOICE_GET],
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
