const RISK_LABELS: Record<string, string> = {
  customer_send: "Customer send",
  pricing: "Pricing",
  delete: "Delete",
};

export function riskLabel(risk: string): string {
  return RISK_LABELS[risk] ?? "Other";
}

const STATUS_LABELS: Record<string, string> = {
  pending: "Waiting",
  locked: "Locked",
  approved: "Approved",
  denied: "Denied",
  expired: "Expired",
  failed: "Failed",
};

export function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status;
}

const VIA_LABELS: Record<string, string> = {
  screen: "on this screen",
  notification: "from the phone notification",
  chat_code: "with a code typed in chat",
};

export function viaLabel(via: string): string {
  return VIA_LABELS[via] ?? via;
}
