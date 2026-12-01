// One compact line naming the response behind a hard failure: the status, the headers worth keeping and a short
// body excerpt. The copier publishes reader errors in status.json, and both the readers and the copier's own fetch
// use this so the published message says what the catalog actually answered. ESM, no dependencies.
const HEADERS = [["server", "server"], ["retry-after", "retry-after"], ["cf-ray", "cf-ray"]];
export function evidence(status, headers, body) {
  const parts = [];
  if (status != null) parts.push("status " + status);
  for (const [name, label] of HEADERS) {
    const v = String(headers?.get?.(name) ?? "").replace(/\s+/g, " ").trim();
    if (v) parts.push(label + " " + v);
  }
  const excerpt = String(body || "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (excerpt) parts.push(`body: "${excerpt.replace(/"/g, "'")}"`);
  return parts.length ? " [" + parts.join("; ") + "]" : "";
}
