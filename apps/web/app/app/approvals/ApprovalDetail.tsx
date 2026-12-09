import { Card, LocalTime, PageHeader } from "@/components/ui";
import type { ApprovalRow } from "@/lib/approvals/requests";
import { ApprovalActions } from "./ApprovalActions";
import { riskLabel, statusLabel, viaLabel } from "./labels";

export function ApprovalDetail({ approval: a }: { approval: ApprovalRow }) {
  const open = a.status === "pending" || a.status === "locked";
  return (
    <>
    <PageHeader title={a.summary_title} />
    <Card padding="default">
      <div style={{ display: "grid", gap: "var(--space-3)" }}>
        <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{a.summary_body}</p>
        <dl style={{ margin: 0, display: "grid", gap: "var(--space-1)" }}>
          <div><dt style={{ display: "inline" }}>Asked by: </dt><dd style={{ display: "inline", margin: 0 }}>{a.requested_by_client}</dd></div>
          <div><dt style={{ display: "inline" }}>Type: </dt><dd style={{ display: "inline", margin: 0 }}>{riskLabel(a.risk)}</dd></div>
          <div><dt style={{ display: "inline" }}>Requested: </dt><dd style={{ display: "inline", margin: 0 }}><LocalTime iso={a.created_at} /></dd></div>
          <div><dt style={{ display: "inline" }}>Expires: </dt><dd style={{ display: "inline", margin: 0 }}><LocalTime iso={a.expires_at} /></dd></div>
          <div><dt style={{ display: "inline" }}>Status: </dt><dd style={{ display: "inline", margin: 0 }}>{statusLabel(a.status)}</dd></div>
          {a.decided_via && (
            <div><dt style={{ display: "inline" }}>Decided: </dt><dd style={{ display: "inline", margin: 0 }}>{viaLabel(a.decided_via)}</dd></div>
          )}
        </dl>
        {a.error && <div className="error-message" role="alert">{a.error}</div>}
        {a.status === "locked" && (
          <p style={{ margin: 0 }}>Locked after too many wrong codes — approve or deny here.</p>
        )}
        {open && <ApprovalActions id={a.id} />}
      </div>
    </Card>
    </>
  );
}
