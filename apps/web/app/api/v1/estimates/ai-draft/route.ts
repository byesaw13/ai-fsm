import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withAuth } from "@/lib/auth/middleware";
import { getPool } from "@/lib/db";
import { logger } from "@/lib/logger";
import { runAiDraft } from "@/lib/estimates/ai-draft-run";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  description: z.string().min(1).max(5000),
  job_id: z.string().uuid().optional(),
});

export const POST = withAuth(async (request: NextRequest, session) => {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "Invalid JSON body", traceId: session.traceId } },
      { status: 400 }
    );
  }

  const parseResult = bodySchema.safeParse(body);
  if (!parseResult.success) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "Invalid request body", traceId: session.traceId } },
      { status: 400 }
    );
  }

  const { description, job_id } = parseResult.data;

  try {
    const result = await runAiDraft(getPool(), session.accountId, description, job_id, session.traceId);
    return NextResponse.json(result);
  } catch (error) {
    logger.error("POST /api/v1/estimates/ai-draft error", error as Error, {
      traceId: session.traceId,
    });
    return NextResponse.json(
      { error: { code: "INTERNAL_ERROR", message: "Failed to draft estimate", traceId: session.traceId } },
      { status: 500 }
    );
  }
});
