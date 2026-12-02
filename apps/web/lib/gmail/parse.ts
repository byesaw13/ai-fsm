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
  to: string[];
  deliveredTo: string | null;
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

/** Drop quoted lines and everything from the "On ... wrote:" header on. */
export function stripQuoted(text: string): string {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^On .+ wrote:\s*$/.test(line.trim())) break;
    if (line.trimStart().startsWith(">")) continue;
    out.push(line);
  }
  return out.join("\n").trim();
}

function addresses(value: string | undefined): string[] {
  if (!value) return [];
  return (value.match(/[^\s<>,;"']+@[^\s<>,;"']+/g) ?? []).map((a) => a.toLowerCase());
}

function decode(data: string | undefined): string {
  return data ? Buffer.from(data, "base64url").toString("utf8") : "";
}

function findPart(part: GmailPart | undefined, mime: string): string | null {
  if (!part) return null;
  if (part.mimeType === mime && part.body?.data) return decode(part.body.data);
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
  const headers = new Map<string, string>();
  for (const h of raw.payload?.headers ?? []) headers.set(h.name.toLowerCase(), h.value);
  const h = (name: string) => headers.get(name.toLowerCase());

  const plain = findPart(raw.payload, "text/plain");
  const html = plain === null ? findPart(raw.payload, "text/html") : null;
  const body = plain ?? (html !== null ? htmlToText(html) : "");

  const from = addresses(h("from"))[0] ?? "";
  return {
    from,
    to: addresses(h("to")),
    deliveredTo: addresses(h("delivered-to"))[0] ?? null,
    threadId: raw.threadId,
    messageId: raw.id,
    labels: raw.labelIds ?? [],
    date: new Date(Number(raw.internalDate) || Date.parse(h("date") ?? "") || Date.now()),
    subject: h("subject") ?? "",
    text: stripQuoted(body).slice(0, MAX_BODY),
    bulk: h("list-unsubscribe") !== undefined || /^no-?reply@/.test(from),
    automated: h("x-dovetails-automated") === "1",
  };
}
