export type PhoneLocationMode = "off" | "shadow" | "live";

export function phoneLocationMode(raw: string | undefined): PhoneLocationMode {
  const value = raw?.trim().toLowerCase();
  if (value === "shadow" || value === "live") return value;
  return "off";
}
