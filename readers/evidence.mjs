// Keep in sync with the private copy in readers/aspen.mjs: a reader must be one self-contained ESM, so it cannot
// import a sibling module.
// One compact line naming the response behind a hard failure: the status, the headers worth keeping and a short
// body excerpt. The copier publishes reader errors in status.json, and its own fetch uses this so the published
// message says what the catalog actually answered. ESM, no dependencies.
const HEADERS = [["server", "server"], ["retry-after", "retry-after"], ["cf-ray", "cf-ray"]];

// Addresses are redacted before clipping, so a published excerpt never names a visitor, a host or a gateway.
// Strict IPv4 (0-255, no leading zeros, not inside a longer dotted number) leaves version strings like 26.10.00.47
// alone. IPv6 covers the usual forms: full groups, compressed "::", and IPv4-mapped/compatible.
const OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4 = new RegExp(`(?<![\\d.])${OCTET}(?:\\.${OCTET}){3}(?!\\.?\\d)`, "g");
const IPV4_CORE = `${OCTET}(?:\\.${OCTET}){3}`;
const H = "[0-9a-fA-F]{1,4}";
const IPV6 = new RegExp(
  "(?<![:.\\w])(?:" +
  `${H}(?::${H}){7}` +                    // eight full groups, no compression
  `|(?:${H}(?::${H}){0,6})?::(?:${H}(?::${H}){0,6})?` + // every compressed form contains ::
  `|(?:${H}:){1,4}:${IPV4_CORE}` +         // compressed hextets then IPv4
  `|::(?:ffff(?::0{1,4})?:)?${IPV4_CORE}` +// IPv4-mapped or -compatible
  `)(?![:\\w])(?!\\.[0-9a-fA-F])`,
  "g",
);
const redact = s => s.replace(IPV6, "<address>").replace(IPV4, "<address>");

export function evidence(status, headers, body) {
  const parts = [];
  if (status != null) parts.push("status " + status);
  for (const [name, label] of HEADERS) {
    const v = String(headers?.get?.(name) ?? "").replace(/\s+/g, " ").trim();
    if (v) parts.push(label + " " + v);
  }
  const excerpt = redact(String(body || "")).replace(/\s+/g, " ").trim().slice(0, 200);
  if (excerpt) parts.push(`body: "${excerpt.replace(/"/g, "'")}"`);
  return parts.length ? " [" + parts.join("; ") + "]" : "";
}
