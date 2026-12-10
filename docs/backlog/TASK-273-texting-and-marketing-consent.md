# TASK-273: Texting customers and marketing consent from chat

Status:
In Progress

Epic:
EPIC-005 Platform & Delivery

Phase:
Phase 5 (ROADMAP) — Claude and DovetailsOS connection (TASK-267 follow-on, design phase 3d)

Severity:
Medium. Claude could draft a reply or a payment nudge but not send it, and there was no record of whether a customer wants marketing.

Scope:
- `reply_to_customer` and `send_billing_text`, both risk `customer_send`:
  - The owner taps to approve, and the push shows the whole text: "To Name (603) 555-0142: …". Approval pushes now allow 640 characters; other pushes keep 180.
  - Texts are capped at 480 characters so they always fit.
  - Both are refused without texting consent, and say so when the customer replied STOP.
- `send_billing_text` covers a sent, unpaid invoice. It adds the invoice number, amount due, pay link and STOP line after an optional message of Claude's own. It is refused for a draft, a void invoice, or one with nothing due.
- `reply_to_customer` can append our standard marketing question (`MARKETING_ASK`).
- Both send through `POST /api/v1/clients/:id/sms`. That route:
  - now takes an optional `invoice_id`, and refuses it unless the invoice belongs to the customer, has been sent, and has money due;
  - checks `x-expected-revision`, covering phone, texting consent, and the invoice's status and money (`lib/sms/send-revision.ts`), so a STOP, a new number or a payment after approval blocks the text (409);
  - runs its lookups in the caller's account session.
- Marketing consent (migration 234):
  - New columns on clients: `marketing_consent` (default false), plus its timestamp, source and consent text.
  - Only the customer turns it on: a portal checkbox under "Your info", which they can also untick, or a bare YES while our latest text to them, within 14 days, was the marketing question.
  - Otherwise YES keeps its meanings: confirm the next appointment, or re-subscribe.
  - STOP also clears marketing.
  - No tool takes a `marketing_consent` input.
- `get_client_summary` reports `texts` (agreed / opted_out / not_agreed) and `marketing_consent`.
- Trimming:
  - The approval sentence on risky tools is shorter, and "through ai-fsm's … route" filler is gone.
  - The two longest descriptions are tightened.
  - Tool results are compact JSON.
  - The listing is 102.4 KB → 100.7 KB; most of it is input schemas.

Out of scope:
- Marketing sends themselves (none exist yet). Any future marketing tool must refuse without `marketing_consent`, and marketing email must carry an unsubscribe link.

Acceptance Criteria:
- Claude can text a customer or nudge an unpaid invoice only after the owner's tap, and never without texting consent.
- A customer who opts out between the request and the tap gets nothing. The same goes for an invoice paid in between.
- Marketing starts off for everyone, and only the customer turns it on.
- Claude lists 102 tools; other apps 101; DovetailsOS 27.

Tests:
- `lib/mcp/__tests__/write-tools.integration.test.ts` "texting customers (TASK-273)":
  - refusals: no consent, STOP, too long, draft invoice, nothing due;
  - the whole text appears in the push;
  - sends after approval;
  - a STOP or a payment after the request blocks the send;
  - the marketing question is appended, and refused once they've already agreed.
- The send-audit test counts the approved texts.
- `app/api/internal/sms/__tests__/route.unit.test.ts`: STOP clears marketing; YES after the question turns it on; YES without it doesn't.
- `lib/portal/__tests__/portal-self-service.integration.test.ts`: the portal checkbox on and off; preview is read-only.
- `lib/push/__tests__/payload.unit.test.ts` and `lib/approvals/__tests__/approvals.integration.test.ts`: approval push length.
- `lib/mcp/tools/__tests__/registry.test.ts`: no tool takes `marketing_consent`; the customer_send list.
