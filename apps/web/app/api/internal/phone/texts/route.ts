/**
 * POST /api/internal/phone/texts — texts the owner typed in the phone's own
 * Messages app (TASK-260). Kept for customers' numbers and recent new leads. Customer texts
 * coming in use /api/internal/sms instead.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logger } from "@/lib/logger";
import { getOwnerContext } from "@/lib/db/phone";
import { ingestOwnText, phoneAppAuthorized, type IngestResult } from "@/lib/phone-app/ingest";
import { readJsonCapped } from "@/lib/http/body";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  texts: z
    .array(
      z.object({
        id: z.string().min(1).max(200),
        phone: z.string().min(3).max(30),
        body: z.string().max(5000),
        sent_at: z.string().datetime({ offset: true }),
      }),
    )
    .min(1)
    .max(100),
});

export async function POST(req: NextRequest) {
  if (!phoneAppAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // Up to 100 texts of 5,000 characters each.
  const read = await readJsonCapped(req, 1024 * 1024);
  if (!read.ok && read.status === 413) return NextResponse.json({ error: "Request too large" }, { status: 413 });
  const parsed = bodySchema.safeParse(read.ok ? read.value : null);
  if (!parsed.success) {
    return NextResponse.json({ error: "Validation failed" }, { status: 400 });
  }
  try {
    const { accountId, userId } = await getOwnerContext();
    const results: Record<string, IngestResult> = {};
    for (const t of parsed.data.texts) {
      results[t.id] = await ingestOwnText(accountId, userId, {
        id: t.id,
        phone: t.phone,
        body: t.body,
        sentAt: new Date(t.sent_at),
      });
    }
    return NextResponse.json({ ok: true, results });
  } catch (err) {
    logger.error("phone texts ingest failed", err as Error);
    return NextResponse.json({ error: "Texts failed" }, { status: 500 });
  }
}
