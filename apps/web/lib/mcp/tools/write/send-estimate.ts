import { z } from "zod";
import type { ApprovalSummary, Session, WriteToolModule } from "../types";
import { DESTRUCTIVE, money, NEEDS_APPROVAL } from "../shared";
import { callRoute } from "./call-route";
import { withReadOnlySession } from "../../read-session";
import { estimateSendRevision, loadEstimateSendPlan } from "../../../estimates/send-revision";

const inputShape = { estimate_id: z.string().uuid() };
const schema = z.object(inputShape);

function plan(ctx: Session, estimate_id: string) {
  return withReadOnlySession(ctx, (exec) => loadEstimateSendPlan(exec, ctx.accountId, estimate_id));
}

export async function summarize(ctx: Session, input: unknown): Promise<ApprovalSummary> {
  const { estimate_id } = schema.parse(input);
  const p = await plan(ctx, estimate_id);
  return {
    title: `Send estimate ${p.estimate_number ?? ""}`.trim(),
    body: `To ${p.client_name} (${p.to}) · ${money(p.total).formatted}${p.status === "sent" ? " · resend" : ""}`,
    entity_type: "estimate",
    entity_id: estimate_id,
  };
}

/** updated_at, recipient and total: a change to any is caught at approval and again under lock in the route. */
export async function readRevision(ctx: Session, input: unknown): Promise<string | null> {
  const { estimate_id } = schema.parse(input);
  return estimateSendRevision(await plan(ctx, estimate_id));
}

// Runs only from the approval executor (ctx.allowCustomerSend, ctx.approvedRevision).
export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const { estimate_id } = schema.parse(input);
  const { json } = await callRoute(ctx, "POST", `/api/v1/estimates/${estimate_id}/send`, {}, {
    expectedRevision: ctx.approvedRevision,
  });
  const r = json as { sentTo?: string | null; emailSkipped?: boolean };
  return { estimate_id, sent: true, sent_to: r.sentTo ?? null };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "send_estimate",
  title: "Send estimate",
  description:
    "Send a draft (or resend a sent) estimate to the customer by email, or by text when they consented and prefer texts, with the link to view and approve it. A first send is refused until hours and costs are filled in, or when the price is below the cost floor. " +
    NEEDS_APPROVAL,
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["POST /api/v1/estimates/:id/send"],
  risk: "customer_send",
  summarize,
  readRevision,
  run,
};

export default tool;
