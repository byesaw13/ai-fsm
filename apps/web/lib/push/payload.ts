/**
 * Web Push payload shaping (EPIC-005 TASK-118). Pure — no I/O — so it is unit
 * tested and shared by every trigger. The service worker reads `title`, `body`,
 * `data.url`, and `tag` (see public/sw.js).
 */

export interface PushInput {
  title: string;
  body?: string;
  /** Where notificationclick navigates. Defaults to the app root. */
  url?: string;
  /** Collapse key — a later push with the same tag replaces the earlier one. */
  tag?: string;
  /** Approval request id. When set, the notification gets Approve/Deny actions. */
  approvalId?: string;
}

export interface PushMessage {
  title: string;
  body: string;
  tag: string;
  data: { url: string; approvalId?: string };
  actions?: { action: "approve" | "deny"; title: string }[];
}

/** Same-origin app path only: no "//" or "/\\" prefix, no whitespace or backslashes (browsers strip/convert those, giving off-origin URLs). */
export const SAFE_PATH_RE = /^\/(?![\/\\])[^\s\\]*$/;

const TITLE_MAX = 80;
const BODY_MAX = 180;
/** Approval pushes carry the whole text of a customer message (TASK-273), so they get more room. */
export const APPROVAL_BODY_MAX = 640;

function clamp(s: string, max: number): string {
  const t = s.trim();
  return t.length <= max ? t : t.slice(0, max - 1).trimEnd() + "…";
}

/**
 * Normalize a trigger's input into the wire message: clamp lengths, default the
 * url to "/", and fall back to a per-message tag so distinct notifications don't
 * silently collapse. Returns the object; callers JSON.stringify for transport.
 */
export function buildPushPayload(input: PushInput): PushMessage {
  const url = input.url && SAFE_PATH_RE.test(input.url) ? input.url : "/";
  const msg: PushMessage = {
    title: clamp(input.title || "Dovetails", TITLE_MAX),
    body: clamp(input.body ?? "", input.approvalId ? APPROVAL_BODY_MAX : BODY_MAX),
    tag: (input.tag && input.tag.trim()) || `dovetails-${url}`,
    data: { url },
  };
  if (input.approvalId) {
    msg.data.approvalId = input.approvalId;
    msg.actions = [
      { action: "approve", title: "Approve" },
      { action: "deny", title: "Deny" },
    ];
  }
  return msg;
}
