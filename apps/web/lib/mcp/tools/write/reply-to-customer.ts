import { z } from "zod";
import { ToolUserError, type ApprovalSummary, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE, NEEDS_APPROVAL } from "../shared";
import { MARKETING_ASK } from "../../../sms/consent";
import { assertFits, loadRecipient, readTextRevision, sendText, textSummaryBody, TEXT_MAX } from "./text-common";

const inputShape = {
  client_id: z.string().uuid(),
  message: z.string().trim().min(1).max(TEXT_MAX).describe("The exact text, as the customer will read it"),
  job_id: z.string().uuid().optional().describe("Job to file it under; default their open job"),
  ask_marketing_consent: z
    .boolean()
    .optional()
    .describe("Add our standard question asking whether they want offers and seasonal reminders; a YES reply turns marketing on"),
};
const schema = z.object(inputShape);
type Input = z.infer<typeof schema>;

export async function compose(ctx: Session, a: Input) {
  const r = await loadRecipient(ctx, a.client_id);
  if (a.ask_marketing_consent && r.marketing_consent) throw new ToolUserError(`${r.name} already agreed to offers and reminders`);
  const text = assertFits(a.ask_marketing_consent ? `${a.message} ${MARKETING_ASK}` : a.message);
  return { r, text };
}

export async function summarize(ctx: Session, input: unknown): Promise<ApprovalSummary> {
  const a = schema.parse(input);
  const { r, text } = await compose(ctx, a);
  return { title: `Text ${r.name}`, body: textSummaryBody(r, text), entity_type: "client", entity_id: a.client_id };
}

export async function readRevision(ctx: Session, input: unknown): Promise<string | null> {
  return readTextRevision(ctx, schema.parse(input).client_id, null);
}

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const a = schema.parse(input);
  const { r, text } = await compose(ctx, a);
  const sent = await sendText(ctx, a.client_id, { message: text, ...(a.job_id ? { job_id: a.job_id } : {}) });
  return { sent: true, to: r.name, phone: sent.phone, text, job_id: sent.job_id, communication_id: sent.communication_id };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "reply_to_customer",
  title: "Text a customer",
  description:
    "Send a customer a text from the business number, e.g. to answer their question. Refused if they haven't agreed to texts or replied STOP. The owner's push shows the whole text. " +
    NEEDS_APPROVAL,
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["POST /api/v1/clients/:id/sms"],
  risk: "customer_send",
  summarize,
  readRevision,
  run,
};

export default tool;
