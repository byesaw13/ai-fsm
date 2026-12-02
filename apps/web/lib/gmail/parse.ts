// Pure parsing of Gmail API messages (users.messages.get?format=full).

export interface GmailPart {
  mimeType?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string };
  parts?: GmailPart[];
}

export interface GmailRawMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  internalDate?: string;
  payload?: GmailPart;
}

export interface ParsedMessage {
  from: string;
  /** First Reply-To address, or null. */
  replyTo: string | null;
  to: string[];
  cc: string[];
  /** Every Delivered-To header (the mailbox and any alias it was routed through). */
  deliveredTo: string[];
  threadId: string;
  messageId: string;
  labels: string[];
  date: Date;
  subject: string;
  text: string;
  bulk: boolean;
  automated: boolean;
}

const MAX_BODY = 1000;

const NO_REPLY = /^(?:no[-_.]?reply|do[-_.]?not[-_.]?reply|notifications?)(?:[-+._][^@]*)?@/;

/** Where a quoted earlier message starts: Gmail, Outlook and plain "Original Message" forms. */
function quoteStartsAt(lines: string[], i: number): boolean {
  const line = lines[i].trim();
  if (/^On .+ wrote:$/.test(line)) return true;
  // Gmail wraps a long attribution: "On ... <addr>" then "wrote:" ending the next line.
  if (/^On .+/.test(line) && /wrote:$/.test(lines[i + 1]?.trim() ?? "")) return true;
  if (/^-{2,}\s*Original Message\s*-{2,}$/i.test(line)) return true;
  // Outlook header block: "From:" followed within 4 lines by "Sent:" or "Date:".
  if (/^From:\s/i.test(line)) {
    return lines.slice(i + 1, i + 5).some((l) => /^(Sent|Date):\s/i.test(l.trim()));
  }
  return false;
}

/** Drop quoted lines and everything from a quoted-message header on. */
export function stripQuoted(text: string): string {
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (quoteStartsAt(lines, i)) break;
    if (lines[i].trimStart().startsWith(">")) continue;
    out.push(lines[i]);
  }
  return out.join("\n").trim();
}

function addresses(value: string | undefined): string[] {
  if (!value) return [];
  return (value.match(/[^\s<>,;"']+@[^\s<>,;"']+/g) ?? []).map((a) => a.toLowerCase());
}

/** Decode a part body with its declared charset, falling back to UTF-8. */
function decode(part: GmailPart): string {
  const data = part.body?.data;
  if (!data) return "";
  const buf = Buffer.from(data, "base64url");
  const type = part.headers?.find((h) => h.name.toLowerCase() === "content-type")?.value ?? "";
  const charset = /charset="?([^";\s]+)/i.exec(type)?.[1];
  if (charset) {
    try {
      return new TextDecoder(charset).decode(buf);
    } catch {
      /* unknown charset: fall through */
    }
  }
  return buf.toString("utf8");
}

function findPart(part: GmailPart | undefined, mime: string): string | null {
  if (!part) return null;
  if (part.mimeType === mime && part.body?.data) return decode(part);
  for (const child of part.parts ?? []) {
    const found = findPart(child, mime);
    if (found !== null) return found;
  }
  return null;
}

function htmlToText(html: string): string {
  return html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, "")
    .replace(/<\s*(br|\/p|\/div|\/li|\/tr|\/h\d)\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

export function parseMessage(raw: GmailRawMessage): ParsedMessage {
  const headers = new Map<string, string[]>();
  for (const hd of raw.payload?.headers ?? []) {
    const key = hd.name.toLowerCase();
    headers.set(key, [...(headers.get(key) ?? []), hd.value]);
  }
  const h = (name: string) => headers.get(name.toLowerCase())?.[0];

  const plain = findPart(raw.payload, "text/plain");
  const html = plain === null ? findPart(raw.payload, "text/html") : null;
  const body = plain ?? (html !== null ? htmlToText(html) : "");

  const from = addresses(h("from"))[0] ?? "";
  return {
    from,
    replyTo: addresses(h("reply-to"))[0] ?? null,
    to: addresses(h("to")),
    cc: addresses(h("cc")),
    deliveredTo: (headers.get("delivered-to") ?? []).flatMap((v) => addresses(v)),
    threadId: raw.threadId,
    messageId: raw.id,
    labels: raw.labelIds ?? [],
    date: new Date(Number(raw.internalDate) || Date.parse(h("date") ?? "") || Date.now()),
    subject: h("subject") ?? "",
    text: stripQuoted(body.replace(/\u0000/g, "")).slice(0, MAX_BODY),
    bulk:
      h("list-unsubscribe") !== undefined ||
      /^(bulk|list)$/i.test(h("precedence")?.trim() ?? "") ||
      NO_REPLY.test(from),
    automated: h("x-dovetails-automated") === "1",
  };
}
