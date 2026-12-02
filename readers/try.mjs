// node readers/try.mjs <system> <catalog link> [pages...]  -> plan + first rows of the pages asked (default page 1 of each task)
// Asks the library at most once a second, like the copier.
const [sys, url, ...pg] = process.argv.slice(2);
const R = await import(`./${sys}.mjs`), lib = R.libFromUrl(url);
if (!lib) { console.log("libFromUrl: null"); process.exit(1); }
let next = 0, n = 0;
const ctx = { log: console.log, async fetch(u, init = {}) {
  const now = Date.now(), at = Math.max(next, now); next = at + 1000; if (at > now) await new Promise(r => setTimeout(r, at - now));
  n++; const t = Date.now();
  const r = await fetch(u, { ...init, headers: { "User-Agent": "NomadLibrary/1.0 (+https://library.nomadovernormal.com)", ...(init.headers || {}) }, signal: AbortSignal.timeout(60e3) });
  if (process.env.V) console.log(`  [${r.status} ${Date.now() - t}ms] ${String(u).slice(0, 150)}`);
  if (!(r.ok || (init.redirect === "manual" && r.status >= 300 && r.status < 400))) throw new Error(`HTTP ${r.status} from ${new URL(u).host}`);
  return r;
} };
console.log("lib", lib, "record", R.recordTemplate(lib));
if (R.libraryName) console.log("name:", await R.libraryName(lib, ctx).catch(e => "ERR " + e.message));
const plan = await R.plan(lib, ctx);
console.log("plan", JSON.stringify(plan).slice(0, 900), `(${n} requests)`);
for (const t of plan) for (const p of (pg.length ? pg.map(Number) : [1])) {
  if (p > t.pages) continue;
  const rows = await R.page(lib, t, p, ctx);
  console.log(`${t.key || t.f} page ${p}: ${rows.length} rows`, rows.slice(0, 2).map(r => JSON.stringify(r)).join("\n   "));
}
console.log(n, "requests");
