// A plan step cut short by the slice's time budget carries on next slice without asking the catalog the same thing twice.
//   node --test test/plan-tape.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { tapeFetch } from "../plan-tape.mjs";
import { plan as vegaPlan, libFromUrl as vegaLib } from "../readers/vega.mjs";

// a Vega catalog with 40,000 DVDs: its plan needs a dozen or so counts, one slice fits `perSlice` requests
function vega(asked) {
  return async (url, init = {}) => {
    asked.push(url + (init.body || ""));
    if (/material-types/.test(url)) return Response.json([{ code: "g", description: "DVD" }]);
    const b = JSON.parse(init.body), years = b.dateFrom ? +b.dateTo - +b.dateFrom + 1 : 148;
    return Response.json({ data: [], totalResults: Math.round(40000 * years / 148) });
  };
}
async function slices(asked, perSlice, max = 40) {
  let st = {};
  for (let n = 1; n <= max; n++) {
    let left = perSlice, late = false;
    const real = vega(asked), live = (u, i) => { if (left-- <= 0) { late = true; throw Object.assign(new Error("time budget"), { budget: true }); } return real(u, i); };
    try { const p = await vegaPlan(vegaLib("https://x.na.iiivega.com/"), { log() {}, fetch: tapeFetch(st, live) }); if (!late) return { n, p }; } catch (e) { if (!late) throw e; }
    st = JSON.parse(JSON.stringify(st));   // saved and loaded, like the state file
  }
  return { n: Infinity };
}
test("a slow Vega catalog's plan finishes over several slices and no question is asked twice", async () => {
  const asked = [], whole = [];
  const a = await slices(asked, 3), b = await slices(whole, 1000);
  assert.ok(a.n > 2 && a.n < 12, `took ${a.n} slices`);
  assert.deepEqual(a.p, b.p, "same plan as one uninterrupted slice");
  assert.equal(new Set(asked).size, asked.length, "nothing asked twice");
  assert.equal(asked.length, whole.length);
});
test("a search session from an earlier slice is started again, but only once", async () => {
  const st = {}, asked = [];
  const live = async (url, init = {}) => { asked.push(url); return new Response("ok " + url, { headers: init.headers?.cookie ? {} : { "set-cookie": "s=" + asked.length } }); };
  let f = tapeFetch(st, live);
  await f("https://p.org/open"); await f("https://p.org/list", { headers: { cookie: "s=1" } });
  f = tapeFetch(st, live);
  const r = await f("https://p.org/open");
  assert.deepEqual(r.headers.getSetCookie(), ["s=3"], "a fresh session");
  assert.equal(asked.length, 3);
  f = tapeFetch(st, live);
  assert.deepEqual((await f("https://p.org/open")).headers.getSetCookie(), ["s=3"], "the second time it is kept, so the plan moves on");
  assert.equal(asked.length, 3);
});
test("redirects, addresses, headers and missing pages come back as they were; a refusal is never kept", async () => {
  const st = {}; let n = 0;
  const live = async url => { n++; if (/gone/.test(url)) throw Object.assign(new Error("HTTP 404 from p.org"), { permanent: true }); if (/no/.test(url)) throw Object.assign(new Error("refused us (HTTP 403)"), { permanent: true, resting: true });
    return /hop/.test(url) ? new Response(null, { status: 302, headers: { location: "/there" } }) : Object.defineProperty(new Response("[1]", { headers: { "x-total-count": "7" } }), "url", { value: "https://p.org/final" }); };
  for (let i = 0; i < 2; i++) {
    const f = tapeFetch(st, live);
    const a = await f("https://p.org/hop"); assert.equal(a.status, 302); assert.equal(a.headers.get("location"), "/there");
    const b = await f("https://p.org/x"); assert.equal(b.url, "https://p.org/final"); assert.equal(b.headers.get("x-total-count"), "7"); assert.deepEqual(await b.json(), [1]);
    await assert.rejects(f("https://p.org/gone"), /404/);
  }
  assert.equal(n, 3);
  for (let i = 0; i < 2; i++) await assert.rejects(tapeFetch(st, live)("https://p.org/no"), /refused/);
  assert.equal(n, 5, "a refusal is not remembered as an answer");
});
