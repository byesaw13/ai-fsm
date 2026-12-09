import { withDbSession } from "../db";
import type { Executor, Session } from "./tools/types";

/**
 * Run `fn` in a read-only, RLS-scoped transaction as `session`. Two guards back
 * the read-tool contract: `withDbSession` sets the app.current_* vars the RLS
 * policies read, and `transaction_read_only` makes Postgres reject any write.
 * (Lives apart from server.ts so tool modules can use it without an import cycle.)
 */
export async function withReadOnlySession<T>(
  session: Session,
  fn: (exec: Executor) => Promise<T>,
): Promise<T> {
  return withDbSession(session, async (client) => {
    await client.query("SET LOCAL transaction_read_only = on");
    return fn({
      async query<R extends Record<string, unknown>>(text: string, params?: unknown[]) {
        const result = await client.query<R>(text, params);
        return { rows: result.rows };
      },
    });
  });
}
