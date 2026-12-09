import Link from "next/link";
import type { Route } from "next";
import { Card, EmptyState, LocalTime } from "@/components/ui";
import type { ApprovalRow } from "@/lib/approvals/requests";
import { riskLabel, statusLabel } from "./labels";

function Rows({ rows }: { rows: ApprovalRow[] }) {
  return (
    <div style={{ display: "grid", gap: "var(--space-3)" }}>
      {rows.map((a) => (
        <Link key={a.id} href={`/app/approvals/${a.id}` as Route} style={{ textDecoration: "none", color: "inherit" }}>
          <Card padding="default">
            <div style={{ fontWeight: 600 }}>{a.summary_title}</div>
            <div style={{ fontSize: "var(--text-sm)", color: "var(--fg-muted)" }}>
              {riskLabel(a.risk)} · {a.requested_by_client} · {statusLabel(a.status)} · <LocalTime iso={a.created_at} />
            </div>
          </Card>
        </Link>
      ))}
    </div>
  );
}

export function ApprovalList({ pending, decided }: { pending: ApprovalRow[]; decided: ApprovalRow[] }) {
  if (pending.length === 0 && decided.length === 0) {
    return <EmptyState title="Nothing waiting for your approval." />;
  }
  return (
    <div style={{ display: "grid", gap: "var(--space-5)" }}>
      {pending.length > 0 ? (
        <section><h2>Waiting for you</h2><Rows rows={pending} /></section>
      ) : (
        <EmptyState title="Nothing waiting for your approval." />
      )}
      {decided.length > 0 && (
        <section><h2>Recently decided</h2><Rows rows={decided} /></section>
      )}
    </div>
  );
}
