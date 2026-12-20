// node readers/try-encore.mjs <catalog link>   -> plan + first page, at the copier's pace, and the real reason when a connection fails
import * as R from "./encore.mjs";
const lib = R.libFromUrl(process.argv[2]); let last = 0;
const ctx = { log: console.log, async fetch(u, o = {}) {
  const w = last + 5500 - Date.now(); if (w > 0) await new Promise(r => setTimeout(r, w));
  try { const r = await fetch(u, { ...o, headers: { ...(o.headers || {}), "user-agent": "NomadLibrary/1.0 (+https://library.nomadovernormal.com)" }, signal: AbortSignal.timeout(60e3) }); console.log(r.status, String(u).slice(0, 110)); return r; }
  catch (e) { console.log("no connection:", e.cause?.code || e.cause?.message || e.message, String(u).slice(0, 110)); throw e; } finally { last = Date.now(); }
} };
const plan = await R.plan(lib, ctx); console.log(JSON.stringify(plan));
if (plan.length) { const rows = await R.page(lib, plan[0], 1, ctx); console.log(rows.length, "rows", JSON.stringify(rows[0])); }
