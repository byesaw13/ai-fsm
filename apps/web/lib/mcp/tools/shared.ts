import { formatCents } from "@ai-fsm/money";

/** Read tools: connector apps may call them without asking. */
export const READ_ONLY = { readOnlyHint: true } as const;

/** Structured money value: always includes both raw cents and a display string. */
export function money(cents: number | null | undefined): { cents: number; formatted: string } {
  const value = cents ?? 0;
  return { cents: value, formatted: formatCents(value) };
}

/** Whole minutes between two timestamps, or null if the activity is still open. */
export function durationMinutes(
  startedAt: string | Date | null | undefined,
  endedAt: string | Date | null | undefined,
): number | null {
  if (!startedAt || !endedAt) return null;
  const start = new Date(startedAt).getTime();
  const end = new Date(endedAt).getTime();
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  return Math.max(0, Math.round((end - start) / 60000));
}

/** Write tools: connector apps ask the user before calling them. */
export const DESTRUCTIVE = { destructiveHint: true } as const;

/** How every risky (owner-approval) write tool's description ends. */
export const NEEDS_APPROVAL =
  "Needs the owner's approval: this files a request and pings the owner's phone; nothing happens until they approve. Before calling, tell the owner exactly who and what it affects.";

/** A fraction or percent for an approval summary: "35%", "2.5%". */
export function pct(value: number): string {
  return `${Number(value.toFixed(2))}%`;
}
