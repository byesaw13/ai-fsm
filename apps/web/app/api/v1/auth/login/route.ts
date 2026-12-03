import { NextRequest, NextResponse } from "next/server";
import { compare } from "bcryptjs";
import { z } from "zod";
import { getPool, query } from "@/lib/db";
import { createSession, setSessionCookie } from "@/lib/auth/session";
import { roleSchema } from "@ai-fsm/domain";
import { randomUUID } from "crypto";
import {
  checkRateLimit,
  getClientIp,
  LOGIN_RATE_LIMIT,
  releaseRateLimit,
  shouldAlertLoginBurst,
} from "@/lib/rate-limit";
import { emitAttentionEvent } from "@/lib/attention/emit";
import { logger } from "@/lib/logger";
import { readJsonCapped } from "@/lib/http/body";

export const dynamic = "force-dynamic";

const loginSchema = z.object({
  email: z.string().email(),
  // Enforce a minimum length here (display-only — real enforcement is bcrypt)
  password: z.string().min(8, "Password must be at least 8 characters"),
});

type UserRow = {
  id: string;
  email: string;
  full_name: string;
  role: string;
  account_id: string;
  password_hash: string;
  [key: string]: unknown;
};

export async function POST(request: NextRequest) {
  const traceId = randomUUID();
  // Browser e2e performs many real logins from localhost; unit tests cover
  // exact limiter behavior.
  if (process.env.E2E_DISABLE_LOGIN_RATE_LIMIT === "1") return handleLogin(request, traceId, () => undefined);

  // 5 failed attempts per client per 15 minutes. Every attempt reserves a slot
  // before any await, so parallel guesses can't all slip past the check; the
  // slot is given back unless the attempt turns out to be a failed login, so
  // the owner's own logins never use the limit up.
  const limitKey = `login:${getClientIp(request)}`;
  const rl = checkRateLimit(limitKey, LOGIN_RATE_LIMIT);
  if (!rl.allowed) {
    releaseRateLimit(limitKey);
    return NextResponse.json(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Too many login attempts. Please try again later.",
          traceId,
        },
      },
      {
        status: 429,
        headers: {
          "Retry-After": String(rl.resetAt - Math.floor(Date.now() / 1000)),
          "X-RateLimit-Limit": String(LOGIN_RATE_LIMIT.limit),
          "X-RateLimit-Remaining": "0",
          "X-RateLimit-Reset": String(rl.resetAt),
        },
      }
    );
  }
  let failed = false;
  try {
    return await handleLogin(request, traceId, () => {
      failed = true;
    });
  } finally {
    if (!failed) releaseRateLimit(limitKey);
  }
}

async function handleLogin(request: NextRequest, traceId: string, recordFailure: () => void): Promise<NextResponse> {
  const read = await readJsonCapped(request);
  if (!read.ok) {
    return NextResponse.json(
      {
        error: {
          code: read.status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_JSON",
          message: read.status === 413 ? "Request too large" : "Invalid request body",
          traceId,
        },
      },
      { status: read.status }
    );
  }

  try {
    const parseResult = loginSchema.safeParse(read.value);
    
    if (!parseResult.success) {
      return NextResponse.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid request body",
            details: { issues: parseResult.error.issues },
            traceId,
          },
        },
        { status: 400 }
      );
    }

    const { email, password } = parseResult.data;

    // Look up user by email. The schema allows the same email in multiple
    // accounts, so fail closed instead of guessing which tenant to log into.
    const matches = await query<UserRow>(
      `SELECT * FROM app_login_candidates($1)`,
      [email.toLowerCase().trim()]
    );
    const user = matches[0];

    if (!user) {
      recordFailure();
      return NextResponse.json(
        {
          error: {
            code: "INVALID_CREDENTIALS",
            message: "Invalid email or password",
            traceId,
          },
        },
        { status: 401 }
      );
    }

    if (matches.length > 1) {
      return NextResponse.json(
        {
          error: {
            code: "AMBIGUOUS_LOGIN",
            message: "This email is connected to more than one account. Ask an owner to make the login email unique.",
            traceId,
          },
        },
        { status: 409 }
      );
    }

    // Verify password
    const passwordValid = await compare(password, user.password_hash);
    if (!passwordValid) {
      recordFailure();
      if (shouldAlertLoginBurst(user.id)) await alertLoginBurst(user, traceId);
      return NextResponse.json(
        {
          error: {
            code: "INVALID_CREDENTIALS",
            message: "Invalid email or password",
            traceId,
          },
        },
        { status: 401 }
      );
    }

    // Validate role
    const roleParse = roleSchema.safeParse(user.role);
    if (!roleParse.success) {
      return NextResponse.json(
        {
          error: {
            code: "INTERNAL_ERROR",
            message: "Invalid user role",
            traceId,
          },
        },
        { status: 500 }
      );
    }

    // Create session
    const token = await createSession({
      userId: user.id,
      accountId: user.account_id,
      role: roleParse.data,
    });

    await setSessionCookie(token);

    return NextResponse.json({
      user: {
        id: user.id,
        email: user.email,
        full_name: user.full_name,
        role: user.role,
        account_id: user.account_id,
      },
    });
  } catch (error) {
    logger.error("Login error", error, { traceId });
    return NextResponse.json(
      {
        error: {
          code: "INTERNAL_ERROR",
          message: "An unexpected error occurred",
          traceId,
        },
      },
      { status: 500 }
    );
  }
}

/**
 * One owner alert (push + email + inbox) when an account sees a burst of
 * failed sign-ins from many addresses. Its own short transaction; never
 * throws, so the 401 answer is unaffected.
 */
async function alertLoginBurst(user: UserRow, traceId: string): Promise<void> {
  const hour = new Date().toISOString().slice(0, 13);
  const db = await getPool().connect();
  try {
    // emitAttentionEvent uses a SAVEPOINT, which needs a transaction.
    await db.query("BEGIN");
    await emitAttentionEvent(db, {
      accountId: user.account_id,
      type: "auth.login_burst",
      entityType: "user",
      entityId: user.id,
      title: "Many failed sign-ins on your account",
      summary: "More than 20 wrong passwords in the last hour. If this wasn't you, change your password.",
      href: "/app/settings",
      dedupeKey: `login-burst:${user.id}:${hour}`,
    });
    await db.query("COMMIT");
    logger.warn("Login burst alert raised", { traceId, userId: user.id });
  } catch (err) {
    await db.query("ROLLBACK").catch(() => undefined);
    logger.error("Login burst alert failed (login unaffected)", err, { traceId, userId: user.id });
  } finally {
    db.release();
  }
}
