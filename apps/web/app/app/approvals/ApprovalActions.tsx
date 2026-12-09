"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui";

/** Approve / Deny for a pending or locked request; posts via "screen", then refreshes the page. */
export function ApprovalActions({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function decide(action: "approve" | "deny") {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/v1/approvals/${id}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ via: "screen" }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(data?.error?.message ?? "Something went wrong. Please try again.");
      }
      router.refresh();
    } catch {
      setError("Could not reach the server. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "grid", gap: "var(--space-2)" }}>
      {error && (
        <div className="error-message" role="alert" data-testid="approval-error">
          {error}
        </div>
      )}
      <div style={{ display: "flex", gap: "var(--space-2)" }}>
        <Button type="button" disabled={busy} onClick={() => decide("approve")}>Approve</Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={() => decide("deny")}>Deny</Button>
      </div>
    </div>
  );
}
