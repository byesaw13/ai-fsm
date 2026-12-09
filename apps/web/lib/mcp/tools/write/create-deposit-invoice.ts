import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";
import { INVOICE_GET, readInvoice } from "./invoice-common";

const inputShape = {
  job_id: z.string().uuid().describe("Job UUID; the job must have an approved estimate"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { job_id } = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", `/api/v1/jobs/${job_id}/deposit-invoice`);
  const r = json as { invoice_id: string; created: boolean };
  return { created: r.created, invoice: await readInvoice(ctx, r.invoice_id) };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "create_deposit_invoice",
  title: "Create deposit invoice",
  description:
    "Create the draft deposit invoice for a job with an approved estimate (the estimate's deposit, else the company deposit %), through ai-fsm's deposit-invoice route. Returns the existing one (created: false) if there already is one. Nothing goes to the customer.",
  inputShape,
  annotations: DESTRUCTIVE,
  routes: ["POST /api/v1/jobs/:id/deposit-invoice", INVOICE_GET],
  hiddenFrom: ["dovetails-os"],
  run,
};

export default tool;
