// node readers/try-sierra.mjs <catalog url> [x]
//   plan + first page's first 3 rows of each format (paced: 1 request/s, one at a time).
//   x: also fetch a middle page and the last page of each format, to check deep paging reaches the end.
import * as R from "./sierra.mjs";
const lib = R.libFromUrl(process.argv[2] || "https://coolcat.org/");
const deep = process.argv[3] === "x";
let last = 0, n = 0, ms = 0;
const ctx = { log: console.log, async fetch(url, init = {}) {
  const wait = last + 1000 - Date.now(); if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  const t0 = Date.now(); n++;
  const r = await fetch(url, { ...init, headers: { "User-Agent": "Mozilla/5.0 NomadLibrary", ...(init.headers || {}) } });
  const body = await r.text(); ms += Date.now() - t0; last = Date.now();
  return { status: r.status, ok: r.ok, headers: r.headers, text: async () => body };
} };
console.log(lib);
const plan = await R.plan(lib, ctx);
console.log("name:", await R.libraryName(lib, ctx));
console.table(plan.map(({ f, count, pages, parts }) => ({ f, count, pages, parts: parts.map((p) => `m=${p.m}:${p.count}/${p.per}`).join(" ") })));
for (const t of plan) {
  for (const k of deep ? [...new Set([1, Math.ceil(t.pages / 2), t.pages])] : [1]) {
    const t0 = Date.now(); const rows = await R.page(lib, t, k, ctx);
    const per = t.parts[0].per, exp = k < t.pages ? per : t.count - (t.pages - 1) * per;
    console.log(`${t.f} page ${k}/${t.pages}: ${rows.length} rows (expected ~${t.parts.length === 1 ? exp : "?"}), ${Date.now() - t0} ms; Blu-ray ${rows.filter((r) => r.f === "b").length}, on shelf ${rows.filter((r) => r.avail).length}, covers ${rows.filter((r) => r.cover).length}, years ${rows.filter((r) => r.disc).length}`);
    if (k === 1) console.log(rows.slice(0, 3));
  }
}
const pages = plan.reduce((s, t) => s + t.pages, 0);
console.log(`requests: ${n}, avg ${Math.round(ms / Math.max(1, n))} ms each; full copy = ${pages} pages + ${1 + plan.reduce((s, t) => s + t.parts.length, 0)} plan requests`);
console.log("record link:", R.recordTemplate(lib));
