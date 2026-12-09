/**
 * Approve-and-execute for owner-approval requests (TASK-267).
 *
 * The decision is one transaction holding the row lock (SELECT … FOR UPDATE),
 * so concurrent approvals (notification + screen + chat code) run the tool at
 * most once. The tool runs after that commit, outside any transaction (it calls
 * /api/v1 over loopback); its outcome is recorded in a second short transaction
 * and pushed to the owners. If that outcome write fails, the push still goes
 * out from what is known in memory and the caller gets a row built from the
 * decision and outcome, never an error: the tool may already have acted.
 */
import { randomUUID } from "node:crypto";
import { withDbSession } from "../db";
import { appendAuditLog } from "../db/audit";
import { logger } from "../logger";
import { sendPushToUsers } from "../push/send";
import type { AuthSession } from "../auth/middleware";
import { findWriteTool } from "../mcp/tools";
import { ToolUserError, type RiskKind, type Session } from "../mcp/tools/types";
import { codeMatches } from "./codes";
import { CHANGED } from "./revision";
import {
  assertId, assertOwner, NOT_FOUND, ownerIds, ROW_COLUMNS,
  type ApprovalRow, type DecidedVia,
} from "./requests";

const MAX_CODE_ATTEMPTS = 5;
const TOO_MANY = "Too many wrong codes; approve it in Dovetails";
const TITLE_MAX = 80;

/** An error's class and SQLSTATE only: its message may quote row values. */
function errorKind(err: unknown): string {
  if (!(err instanceof Error)) return "unknown";
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" ? `${err.name}/${code}` : err.name;
}

/** Push to the owners when wrong chat codes lock a request, so the attempts are never silent. */
export function lockedPush(title: string): { title: string; body: string } {
  return {
    title: "Approval locked",
    body: `Too many wrong codes for "${title}". Approve or deny it in Dovetails.`,
  };
}

interface LockedRow {
  status: string;
  tool_name: string;
  input: unknown;
  risk: RiskKind;
  revision: string | null;
  code_hash: string;
  failed_code_attempts: number;
  expired: boolean;
  account_id: string;
  requested_by_client: string;
  summary_title: string;
  summary_body: string;
}

type Revision = { value: string | null } | { error: unknown };

function lcFirst(s: string): string {
  return s.charAt(0).toLowerCase() + s.slice(1);
}

/** Outcome push: "Done: …" or "Couldn't …: <error>" (error moves to the body if the title would pass 80). */
export function outcomePush(title: string, body: string, error: string | null): { title: string; body: string } {
  if (error === null) return { title: `Done: ${title}`, body };
  const full = `Couldn't ${lcFirst(title)}: ${error}`;
  if (full.length <= TITLE_MAX) return { title: full, body };
  return { title: `Couldn't ${lcFirst(title)}`, body: error };
}

export async function approveAndExecute(
  session: AuthSession,
  id: string,
  via: DecidedVia,
  code?: string,
): Promise<ApprovalRow> {
  assertOwner(session);
  assertId(id);

  // Read the row without locking to learn the tool and input, and read the
  // record's revision now: readRevision may need its own DB connection, which
  // must not be taken while this request's row lock is held.
  const peek = await withDbSession(session, async (db) => {
    const { rows } = await db.query<{ status: string; tool_name: string; input: unknown; account_id: string; requested_by_client: string }>(
      `SELECT status, tool_name, input, account_id, requested_by_client
         FROM approval_requests WHERE id = $1 AND account_id = $2`,
      [id, session.accountId],
    );
    return rows[0];
  });
  if (!peek) throw new ToolUserError(NOT_FOUND);

  const tool = findWriteTool(peek.tool_name);
  // The identity the tool runs as: the requesting client, the approving owner.
  const execCtx: Session = {
    userId: session.userId,
    accountId: peek.account_id,
    role: "owner",
    traceId: randomUUID(),
    client: peek.requested_by_client,
  };
  let revision: Revision = { value: null };
  if (tool?.readRevision && (peek.status === "pending" || peek.status === "locked")) {
    try {
      revision = { value: await tool.readRevision(execCtx, peek.input) };
    } catch (error) {
      revision = { error };
    }
  }

  type Decision =
    | { reject: string; locked?: { title: string; owners: string[] } }
    | { row: LockedRow; decided: ApprovalRow; owners: string[] };
  const decision = await withDbSession(session, async (db): Promise<Decision> => {
    const { rows } = await db.query<LockedRow & Record<string, unknown>>(
      `SELECT status, tool_name, input, risk, revision, code_hash, failed_code_attempts,
              expires_at <= now() AS expired, account_id, requested_by_client, summary_title, summary_body
         FROM approval_requests WHERE id = $1 AND account_id = $2 FOR UPDATE`,
      [id, session.accountId],
    );
    const row = rows[0];
    if (!row) throw new ToolUserError(NOT_FOUND);
    const audit = (newValue: Record<string, unknown>) =>
      appendAuditLog(db, {
        account_id: session.accountId,
        entity_type: "approval_request",
        entity_id: id,
        action: "update",
        actor_id: session.userId,
        trace_id: session.traceId,
        old_value: { status: row.status },
        new_value: newValue,
      });

    // 1. Status. A locked request can no longer be approved by chat code.
    if (row.status === "locked" && via === "chat_code") throw new ToolUserError(TOO_MANY);
    if (row.status !== "pending" && row.status !== "locked") {
      throw new ToolUserError(`This request is already ${row.status}`);
    }

    // 2. Expiry (persisted, then rejected after commit).
    if (row.expired) {
      await db.query(`UPDATE approval_requests SET status = 'expired' WHERE id = $1`, [id]);
      await audit({ status: "expired" });
      return { reject: "This request expired; ask again" };
    }

    // 3. Chat code. A miss is counted (and committed) before the caller sees it.
    if (via === "chat_code" && !(code && codeMatches(code, row.code_hash))) {
      const attempts = row.failed_code_attempts + 1;
      const lock = attempts >= MAX_CODE_ATTEMPTS;
      await db.query(
        `UPDATE approval_requests
            SET failed_code_attempts = $2, status = CASE WHEN $3 THEN 'locked' ELSE status END
          WHERE id = $1`,
        [id, attempts, lock],
      );
      if (!lock) return { reject: "Wrong code" };
      await audit({ status: "locked", failed_code_attempts: attempts });
      return { reject: TOO_MANY, locked: { title: row.summary_title, owners: await ownerIds(db, session.accountId) } };
    }

    // 4. The record must not have changed since the request.
    let failure: string | null = null;
    if (!tool || row.tool_name !== peek.tool_name) {
      failure = "This action is no longer available";
    } else if ("error" in revision) {
      if (!(revision.error instanceof ToolUserError)) throw revision.error;
      failure = revision.error.message;
    } else if (revision.value !== row.revision) {
      failure = CHANGED;
    }
    if (failure) {
      await db.query(
        `UPDATE approval_requests
            SET status = 'failed', error = $2, decided_by = $3, decided_via = $4, decided_at = now()
          WHERE id = $1`,
        [id, failure, session.userId, via],
      );
      await audit({ status: "failed", error: failure });
      return { reject: failure };
    }

    const approved = await db.query<ApprovalRow & Record<string, unknown>>(
      `UPDATE approval_requests
          SET status = 'approved', decided_by = $2, decided_via = $3, decided_at = now()
        WHERE id = $1
        RETURNING ${ROW_COLUMNS}`,
      [id, session.userId, via],
    );
    await audit({ status: "approved", decided_via: via });
    return { row, decided: approved.rows[0], owners: await ownerIds(db, session.accountId) };
  });

  if ("reject" in decision) {
    if (decision.locked) {
      await sendPushToUsers(session.accountId, decision.locked.owners, {
        ...lockedPush(decision.locked.title),
        url: "/app/approvals/" + id,
        tag: "approval-" + id,
      });
    }
    throw new ToolUserError(decision.reject);
  }
  const { row, owners } = decision;

  // Run the tool outside the transaction. Only an approved customer_send may
  // reach a customer-send route. The check above held only the approval row's
  // lock, so the tool also hands the approved revision to its mutation route,
  // which re-checks it under the record's own row lock before acting
  // (lib/approvals/revision.ts): an edit landing in between is refused there.
  const runCtx: Session = {
    ...execCtx,
    ...(row.risk === "customer_send" ? { allowCustomerSend: true } : {}),
    ...(tool!.readRevision ? { approvedRevision: row.revision } : {}),
  };
  let result: unknown = null;
  let error: string | null = null;
  try {
    result = await tool!.run(runCtx, row.input);
  } catch (err) {
    if (err instanceof ToolUserError) {
      error = err.message;
    } else {
      error = `Internal error (traceId ${runCtx.traceId})`;
      logger.error("approved tool failed", err, { tool: row.tool_name, approvalId: id, traceId: runCtx.traceId });
    }
  }

  // What we know without the outcome write: the decided row plus the outcome.
  let final: ApprovalRow =
    error === null
      ? { ...decision.decided, result: result ?? null }
      : { ...decision.decided, status: "failed", error };
  try {
    final = await withDbSession(session, async (db) => {
      const { rows } = await db.query<ApprovalRow & Record<string, unknown>>(
        error === null
          ? `UPDATE approval_requests SET result = $2 WHERE id = $1 RETURNING ${ROW_COLUMNS}`
          : `UPDATE approval_requests SET status = 'failed', error = $2 WHERE id = $1 RETURNING ${ROW_COLUMNS}`,
        [id, error === null ? JSON.stringify(result ?? null) : error],
      );
      if (error !== null) {
        await appendAuditLog(db, {
          account_id: session.accountId,
          entity_type: "approval_request",
          entity_id: id,
          action: "update",
          actor_id: session.userId,
          trace_id: runCtx.traceId,
          old_value: { status: "approved" },
          new_value: { status: "failed", error },
        });
      }
      return rows[0];
    });
  } catch (err) {
    // The tool already ran (an invoice may be sent): never report "failed" for
    // a bookkeeping error. Log ids only, never the input.
    console.error(
      `approval outcome write failed: approvalId=${id} tool=${row.tool_name} traceId=${runCtx.traceId} ` +
        `succeeded=${error === null ? "yes" : "no"} error=${errorKind(err)}`,
    );
  }

  await sendPushToUsers(session.accountId, owners, {
    ...outcomePush(row.summary_title, row.summary_body, error),
    url: "/app/approvals/" + id,
    tag: "approval-" + id,
  });
  return final;
}
