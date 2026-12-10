/**
 * Owner-approval requests for risky MCP writes (TASK-267). A risky tool files a
 * request here instead of acting; the owner approves it by notification, the
 * ai-fsm screen, or a one-time 6-digit code typed in chat (see ./execute.ts).
 * The raw code is shown only in the owner push; the DB keeps its SHA-256.
 */
import type { PoolClient } from "pg";
import { withDbSession } from "../db";
import { appendAuditLog } from "../db/audit";
import { sendPushToUsers } from "../push/send";
import { APPROVAL_BODY_MAX } from "../push/payload";
import type { AuthSession } from "../auth/middleware";
import { ToolUserError, type RiskKind, type Session, type WriteToolModule } from "../mcp/tools/types";
import { newApprovalCode } from "./codes";

export type DecidedVia = "notification" | "screen" | "chat_code";

export interface ApprovalRow {
  id: string;
  status: string;
  tool_name: string;
  summary_title: string;
  summary_body: string;
  risk: RiskKind;
  entity_type: string;
  entity_id: string | null;
  expires_at: string;
  created_at: string;
  requested_by_client: string;
  decided_via: string | null;
  error: string | null;
  result: unknown;
}

export const NOT_FOUND = "Approval request not found";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The public columns (never code_hash or input). Timestamps as ISO strings.
 * Expiry is lazy (persisted only when someone tries to approve), so a pending
 * or locked row past expires_at is reported here as "expired".
 */
export const ROW_COLUMNS = `id,
  CASE WHEN status IN ('pending', 'locked') AND expires_at <= now() THEN 'expired' ELSE status END AS status,
  tool_name, summary_title, summary_body, risk, entity_type, entity_id,
  to_json(expires_at) #>> '{}' AS expires_at, to_json(created_at) #>> '{}' AS created_at,
  requested_by_client, decided_via, error, result`;

export function assertId(id: string): void {
  if (!UUID_RE.test(id)) throw new ToolUserError(NOT_FOUND);
}

export function assertOwner(session: AuthSession): void {
  if (session.role !== "owner") throw new ToolUserError("Only the owner can approve or deny requests");
}

/** The account's owner-role users (not admins or techs): who gets approval pushes. */
export async function ownerIds(db: PoolClient, accountId: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM users WHERE account_id = $1 AND role = 'owner'`,
    [accountId],
  );
  return rows.map((r) => r.id);
}

const PUSH_BODY_MAX = APPROVAL_BODY_MAX;

/** Filing caps per account, so a runaway caller cannot flood pushes or multiply code guesses. */
export const MAX_OPEN_REQUESTS = 10;
export const MAX_REQUESTS_PER_HOUR = 20;
export const TOO_MANY_OPEN = "Too many approval requests are waiting. Approve or deny the open ones in Dovetails first.";
export const TOO_MANY_PER_HOUR = "Too many approval requests in the last hour. Try again later.";

/** "<body> · <client> · Code 123456", the body shortened so the code always fits (APPROVAL_BODY_MAX). */
export function approvalPushBody(body: string, client: string, code: string): string {
  const suffix = " · " + client + " · Code " + code;
  const room = PUSH_BODY_MAX - suffix.length;
  const text = body.trim();
  const fitted = text.length <= room ? text : text.slice(0, Math.max(0, room - 1)).trimEnd() + "…";
  return fitted + suffix;
}

/**
 * File an approval request for a risky tool call. `summarize` errors
 * (ToolUserError) propagate and nothing is stored. Refused (ToolUserError) when
 * the account already has MAX_OPEN_REQUESTS open (pending or locked, not
 * expired) or filed MAX_REQUESTS_PER_HOUR in the last hour. Owners get a push
 * with the one-time code after commit.
 */
export async function createApprovalRequest(
  ctx: Session,
  tool: WriteToolModule,
  input: unknown,
): Promise<{ approval_id: string; status: "awaiting_approval"; summary: string; expires_at: string }> {
  if (!tool.risk || !tool.summarize) throw new Error(`${tool.name} is not a risky tool`);
  if (!ctx.client) throw new Error("MCP session is missing its caller name");
  const client = ctx.client;
  const summary = await tool.summarize(ctx, input);
  const revision = tool.readRevision ? await tool.readRevision(ctx, input) : null;
  const { code, hash } = newApprovalCode();

  const { row, owners } = await withDbSession(ctx, async (db) => {
    // One filer per account at a time, so concurrent calls cannot all pass the caps.
    await db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`approval-requests:${ctx.accountId}`]);
    const counts = await db.query<{ open: number; recent: number }>(
      `SELECT count(*) FILTER (WHERE status IN ('pending', 'locked') AND expires_at > now())::int AS open,
              count(*) FILTER (WHERE created_at > now() - interval '1 hour')::int AS recent
         FROM approval_requests WHERE account_id = $1`,
      [ctx.accountId],
    );
    if (counts.rows[0].open >= MAX_OPEN_REQUESTS) throw new ToolUserError(TOO_MANY_OPEN);
    if (counts.rows[0].recent >= MAX_REQUESTS_PER_HOUR) throw new ToolUserError(TOO_MANY_PER_HOUR);

    const { rows } = await db.query<{ id: string; expires_at: string }>(
      `INSERT INTO approval_requests
         (account_id, tool_name, input, risk, summary_title, summary_body, entity_type, entity_id,
          revision, requested_by_client, requested_by_user, code_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING id, to_json(expires_at) #>> '{}' AS expires_at`,
      [ctx.accountId, tool.name, JSON.stringify(input ?? null), tool.risk, summary.title, summary.body,
        summary.entity_type, summary.entity_id, revision, client, ctx.userId, hash],
    );
    await appendAuditLog(db, {
      account_id: ctx.accountId,
      entity_type: "approval_request",
      entity_id: rows[0].id,
      action: "insert",
      actor_id: ctx.userId,
      trace_id: ctx.traceId,
      client,
      new_value: { tool_name: tool.name, risk: tool.risk, summary_title: summary.title, status: "pending" },
    });
    return { row: rows[0], owners: await ownerIds(db, ctx.accountId) };
  });

  await sendPushToUsers(ctx.accountId, owners, {
    title: "Approve? " + summary.title,
    body: approvalPushBody(summary.body, client, code),
    url: "/app/approvals/" + row.id,
    tag: "approval-" + row.id,
    approvalId: row.id,
  });

  return { approval_id: row.id, status: "awaiting_approval", summary: summary.title, expires_at: row.expires_at };
}

/** This account's requests, newest first (at most 100), optionally by (effective) status. */
export async function listApprovals(session: AuthSession, status?: string): Promise<ApprovalRow[]> {
  return withDbSession(session, async (db) => {
    const { rows } = await db.query<ApprovalRow & Record<string, unknown>>(
      `SELECT ${ROW_COLUMNS} FROM approval_requests
        WHERE account_id = $1 AND ($2::text IS NULL
          OR CASE WHEN status IN ('pending', 'locked') AND expires_at <= now() THEN 'expired' ELSE status END = $2)
        ORDER BY created_at DESC LIMIT 100`,
      [session.accountId, status ?? null],
    );
    return rows;
  });
}

export async function getApproval(session: AuthSession, id: string): Promise<ApprovalRow> {
  assertId(id);
  return withDbSession(session, async (db) => {
    const { rows } = await db.query<ApprovalRow & Record<string, unknown>>(
      `SELECT ${ROW_COLUMNS} FROM approval_requests WHERE id = $1 AND account_id = $2`,
      [id, session.accountId],
    );
    if (!rows[0]) throw new ToolUserError(NOT_FOUND);
    return rows[0];
  });
}

/** Deny a pending or locked request. No code needed. */
export async function denyApproval(session: AuthSession, id: string, via: DecidedVia): Promise<ApprovalRow> {
  assertOwner(session);
  assertId(id);
  return withDbSession(session, async (db) => {
    const { rows } = await db.query<{ status: string }>(
      `SELECT status FROM approval_requests WHERE id = $1 AND account_id = $2 FOR UPDATE`,
      [id, session.accountId],
    );
    if (!rows[0]) throw new ToolUserError(NOT_FOUND);
    if (rows[0].status !== "pending" && rows[0].status !== "locked") {
      throw new ToolUserError(`This request is already ${rows[0].status}`);
    }
    const updated = await db.query<ApprovalRow & Record<string, unknown>>(
      `UPDATE approval_requests
          SET status = 'denied', decided_by = $2, decided_via = $3, decided_at = now()
        WHERE id = $1
        RETURNING ${ROW_COLUMNS}`,
      [id, session.userId, via],
    );
    await appendAuditLog(db, {
      account_id: session.accountId,
      entity_type: "approval_request",
      entity_id: id,
      action: "update",
      actor_id: session.userId,
      trace_id: session.traceId,
      old_value: { status: rows[0].status },
      new_value: { status: "denied", decided_via: via },
    });
    return updated.rows[0];
  });
}
