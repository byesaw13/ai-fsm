import { z } from "zod";
import type { Session, WriteToolModule } from "../types";
import { DESTRUCTIVE } from "../shared";
import { callRoute } from "./call-route";

const inputShape = {
  estimate_id: z.string().uuid(),
  decision: z.enum(["approved", "declined"]),
  option_id: z.string().uuid().optional().describe("The option the customer chose; required to approve a multi-option estimate"),
};
const schema = z.object(inputShape);

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { estimate_id, decision, option_id } = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", `/api/v1/estimates/${estimate_id}/transition`, {
    status: decision,
    ...(option_id ? { option_id } : {}),
  });
  const r = ((json as { data?: Record<string, unknown> }).data ?? json) as Record<string, unknown>;
  const deposit = typeof r.deposit_invoice_id === "string" ? r.deposit_invoice_id : null;
  return {
    estimate_id,
    status: r.status ?? decision,
    ...(r.job_id ? { job_id: r.job_id } : {}),
    ...(r.deposit_request ? { deposit_request: r.deposit_request } : {}),
    ...(deposit
      ? { deposit_invoice_id: deposit, deposit_note: "Deposit invoice drafted, not sent. send_invoice sends it after the owner's tap." }
      : {}),
    ...(decision === "approved" ? { next: "create_job_from_estimate" } : {}),
  };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "record_customer_decision",
  title: "Record the customer's decision",
  description:
    "Record that the customer approved or declined a sent estimate (told you by text, call or in person). Approving a multi-option estimate needs the chosen option_id. After approval, create_job_from_estimate makes or links the job. A deposit invoice is drafted but not sent (send it with send_invoice). Nothing is sent.",
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["POST /api/v1/estimates/:id/transition"],
  run,
};

export default tool;
