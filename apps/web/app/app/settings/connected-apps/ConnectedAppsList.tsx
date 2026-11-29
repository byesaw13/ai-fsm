"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, ConfirmDialog, EmptyState, LocalTime } from "@/components/ui";

interface ConnectedAppView {
  id: string;
  name: string;
  host: string;
  approvedAt: string | null;
  lastUsedAt: string | null;
}

export function ConnectedAppsList({ apps }: { apps: ConnectedAppView[] }) {
  const router = useRouter();
  const [pending, setPending] = useState<ConnectedAppView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function disconnect() {
    if (!pending) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/v1/settings/connected-apps/${pending.id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(data?.error?.message ?? "Could not disconnect the app");
        return;
      }
      setPending(null);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  if (apps.length === 0) {
    return (
      <EmptyState
        title="No connected apps"
        description="Add Dovetails as a connector in Claude or ChatGPT and approve it here when asked."
      />
    );
  }

  return (
    <>
      {error && (
        <div className="error-message" role="alert">
          {error}
        </div>
      )}
      <div style={{ display: "grid", gap: "var(--space-3)" }}>
        {apps.map((app) => (
          <Card key={app.id} padding="default">
            <div style={{ display: "flex", justifyContent: "space-between", gap: "var(--space-3)", alignItems: "center" }}>
              <div>
                <div style={{ fontWeight: 600 }}>{app.name}</div>
                <div style={{ fontSize: "var(--text-sm)", color: "var(--fg-muted)" }}>
                  {app.host && <>Returns to {app.host} · </>}
                  {app.approvedAt ? (
                    <>
                      Approved <LocalTime iso={app.approvedAt} />
                    </>
                  ) : (
                    "Not approved"
                  )}
                  {" · "}
                  {app.lastUsedAt ? (
                    <>
                      Last used <LocalTime iso={app.lastUsedAt} />
                    </>
                  ) : (
                    "Never used"
                  )}
                </div>
              </div>
              <Button variant="danger" size="sm" onClick={() => setPending(app)}>
                Disconnect
              </Button>
            </div>
          </Card>
        ))}
      </div>
      <ConfirmDialog
        open={pending !== null}
        title={`Disconnect ${pending?.name ?? "app"}?`}
        body="It stops working right away. To use it again, add the connector again and approve it."
        confirmLabel="Disconnect"
        onConfirm={disconnect}
        onCancel={() => setPending(null)}
        loading={busy}
      />
    </>
  );
}
