import type { Connection } from "./contracts";

export function suggestName(
  title: string,
  address: string,
  existing: Connection[],
) {
  let host = "";
  try {
    host = new URL(address).hostname;
  } catch {
    /* An incomplete URL is normal while typing. */
  }
  const slug = (text: string) =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "");
  const base = (slug(title) || slug(host) || "service").slice(0, 70);
  const used = new Set(existing.map((c) => slug(c.name)));
  let candidate = base;
  for (let suffix = 2; used.has(candidate); suffix++)
    candidate = base + "_" + suffix;
  return candidate;
}
