import type { PoolClient } from "pg";
import { z } from "zod";
import { ToolUserError, type ApprovalSummary, type Session, type WriteToolModule } from "../types";
import { DESTRUCTIVE, NEEDS_APPROVAL } from "../shared";
import { callRoute } from "./call-route";
import { withReadOnlySession } from "../../read-session";
import { loadReportEditor, type ReportEditorData } from "../../../job-reports/load";
import { jobReportRevision } from "../../../job-reports/revision";
import { isSmsGatewayConfigured } from "../../../sms/gateway";
import { normalizePhone } from "../../../phone";

const inputShape = {
  job_id: z.string().uuid(),
  channel: z.enum(["email", "sms"]).describe("How the customer gets the link"),
  title: z.string().trim().min(1).max(200).optional().describe("Report title; default the saved one, else the job title"),
  summary: z.string().trim().min(1).max(4000).optional().describe("What was done, in plain words for the customer; default the saved one or the invoice's work summary"),
};
const schema = z.object(inputShape);
type Input = z.infer<typeof schema>;

type Plan = {
  editor: ReportEditorData;
  name: string;
  to: string;
  content: { title: string; summary: string; area: string | null; work_type: string | null; media_ids: string[]; records: unknown[] };
  publish: boolean;
};

function load(ctx: Session, jobId: string) {
  // loadReportEditor only reads (.query(...).rows), which the read-only executor provides.
  return withReadOnlySession(ctx, (exec) => loadReportEditor(exec as unknown as PoolClient, ctx.accountId, jobId));
}

/** Who it goes to and what it says, or a refusal the owner can act on. */
export function plan(editor: ReportEditorData | null, a: Input): Plan {
  if (!editor) throw new ToolUserError("Job not found");
  const r = editor.recipient;
  if (!r.ok) throw new ToolUserError(r.reason);
  let to: string;
  if (a.channel === "email") {
    if (!r.email) throw new ToolUserError(`${r.name ?? "The customer"} has no email on file; add one or send by text`);
    to = r.email;
  } else {
    const phone = normalizePhone(r.phone);
    if (!phone || !r.smsConsent) throw new ToolUserError(`${r.name ?? "The customer"} hasn't agreed to texts; send by email instead`);
    if (!isSmsGatewayConfigured()) throw new ToolUserError("Texting isn't set up; send by email instead");
    to = r.phone ?? phone;
  }
  const report = editor.report;
  const title = a.title ?? report?.title ?? editor.prefill.title;
  const summary = a.summary ?? (report?.summary || editor.prefill.summary);
  if (!summary.trim()) throw new ToolUserError("Say what was done (summary): there's no saved report or invoice work summary to use");
  const media_ids = report?.media_ids?.length ? report.media_ids : editor.photos.slice(0, 40).map((p) => p.id);
  return {
    editor,
    name: r.name ?? "Customer",
    to,
    content: {
      title,
      summary,
      area: report?.area ?? null,
      work_type: report?.work_type ?? null,
      media_ids,
      records: report?.records ?? [],
    },
    publish: !report || report.status !== "published" || a.title !== undefined || a.summary !== undefined,
  };
}

export async function summarize(ctx: Session, input: unknown): Promise<ApprovalSummary> {
  const a = schema.parse(input);
  const p = plan(await load(ctx, a.job_id), a);
  const photos = p.content.media_ids.length;
  return {
    title: `Send job report: ${p.content.title}`,
    body:
      `To ${p.name} (${p.to}) by ${a.channel === "email" ? "email" : "text"} · ${photos} photo${photos === 1 ? "" : "s"}` +
      `${p.publish ? " · publishes the report page" : ""} · "${p.content.summary.slice(0, 140)}${p.content.summary.length > 140 ? "…" : ""}"`,
    entity_type: "job",
    entity_id: a.job_id,
  };
}

export async function readRevision(ctx: Session, input: unknown): Promise<string | null> {
  const { job_id } = schema.parse(input);
  const revision = await withReadOnlySession(ctx, (exec) => jobReportRevision(exec, ctx.accountId, job_id));
  if (revision === undefined) throw new ToolUserError("Job not found");
  return revision;
}

export async function run(ctx: Session, input: unknown): Promise<unknown> {
  const a = schema.parse(input);
  const p = plan(await load(ctx, a.job_id), a);
  const path = `/api/v1/jobs/${a.job_id}/customer-report`;
  let url: string | undefined;
  if (p.publish) {
    // The approved-revision check runs on the publish; the send right after it is ours.
    const { json } = await callRoute(ctx, "POST", path, { action: "publish", ...p.content }, { expectedRevision: ctx.approvedRevision });
    url = (json as { url?: string }).url;
    await callRoute(ctx, "POST", path, { action: "send", channel: a.channel });
  } else {
    await callRoute(ctx, "POST", path, { action: "send", channel: a.channel }, { expectedRevision: ctx.approvedRevision });
  }
  return { job_id: a.job_id, sent: a.channel, to: p.to, title: p.content.title, published: p.publish, ...(url ? { url } : {}) };
}

const tool: WriteToolModule = {
  kind: "write",
  name: "send_customer_report",
  title: "Send job report",
  description:
    "Send the customer the finished job's report page (what was done, with photos) by email or text, publishing it first if needed. It goes to whoever pays the job's invoice, so the invoice must be sent first; texts need the customer's consent. title and summary replace the saved text. " +
    NEEDS_APPROVAL,
  inputShape,
  annotations: DESTRUCTIVE,
  hiddenFrom: ["dovetails-os"],
  routes: ["POST /api/v1/jobs/:id/customer-report"],
  risk: "customer_send",
  summarize,
  readRevision,
  run,
};

export default tool;
