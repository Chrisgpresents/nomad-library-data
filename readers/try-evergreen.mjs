// node readers/try-evergreen.mjs <catalog url> [x]  -> plan + first page's first 3 rows of each task (paced 1 request/s).
// With x it also fetches a middle and the last page of each task. Uses the copier's own User-Agent (a browser one
// meets the Anubis wall at NC Cardinal and Bridgeport) and the copier's 60 s timeout.
import * as R from "./evergreen.mjs";
const lib = R.libFromUrl(process.argv[2] || "https://evgcatalog.kcls.org/eg/opac/home");
const deep = process.argv[3] === "x";
let last = 0, n = 0, busy = 0;
const ctx = { log: console.log, async fetch(url, init = {}) {
  const wait = last + 1000 - Date.now(); if (wait > 0) await new Promise((r) => setTimeout(r, wait)); last = Date.now(); n++;
  const t0 = Date.now();
  try { return await fetch(url, { ...init, signal: AbortSignal.timeout(60e3), headers: { "User-Agent": "NomadLibrary/1.0 (+https://library.nomadovernormal.com)", ...(init.headers || {}) } }); }
  finally { const ms = Date.now() - t0; busy += ms; last = Math.max(last, Date.now() - 1000); if (process.env.V) console.log(`  ${ms} ms ${url.slice(0, 160)}`); }
} };
const T0 = Date.now();
console.log(lib, "\nname:", await R.libraryName(lib, ctx).catch((e) => "(" + e.message + ")"));
const plan = await R.plan(lib, ctx);
const planReq = n;
console.table(plan.map(({ f, count, pages, parts }) => ({ f, count, pages, slices: parts.length, route: parts[0].os ? "opensearch" : "gateway" })));
for (const t of plan) for (const p of t.parts) console.log(" ", t.f, p.n, p.pages, p.os || [p.filter, p.date, p.site].filter(Boolean).join(" "));
console.log(`plan: ${planReq} requests, ${Math.round((Date.now() - T0) / 1000)} s`);
for (const t of plan) {
  for (const k of deep ? [1, Math.ceil(t.pages / 2), t.pages] : [1]) {
    const t0 = Date.now(), r0 = n;
    const rows = await R.page(lib, t, k, ctx);
    console.log(`${t.f} page ${k}/${t.pages}: ${rows.length} rows, ${rows.filter((r) => r.f === "b").length} Blu-ray, ${rows.filter((r) => r.avail).length} on shelf, ${rows.filter((r) => r.cover).length} covers, ${rows.filter((r) => r.disc).length} with year, ${n - r0} requests, ${Date.now() - t0} ms`);
    console.log(rows.slice(0, 3));
  }
}
const slices = plan.reduce((s, t) => s + t.parts.length, 0), pages = plan.reduce((s, t) => s + t.pages, 0);
console.log(`requests: ${n} (${(busy / n / 1000).toFixed(1)} s answer time each). A full copy needs about ${planReq + pages + (plan[0]?.parts[0]?.os ? 0 : 2 * slices)} requests.`);
console.log("record link:", R.recordTemplate(lib));
