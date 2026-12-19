// Encore reader against canned pages. No live catalog is contacted.
//   node --test test/encore.mjs
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { libFromUrl, plan, page } from "../readers/encore.mjs";
const LIB = () => libFromUrl("https://encore.example.org/iii/encore/");
const hit = (id, t) => `<span class="dpBibTitle"><a id="recordDisplayLink2Component_${id}" href="/iii/encore/record/C__Rb${id}__S">${t}</a></span><span class="itemMediaYear">2004</span> title="Available">Available`;
const ctxFor = (body) => { const seen = []; return { seen, log() {}, async fetch(url, init) { seen.push({ url, init }); return new Response(body(url, seen.length), { headers: init.headers.cookie ? {} : { "set-cookie": "JSESSIONID=abc; Path=/" } }); } }; };

test("rows are read and the session cookie is kept on the library", async () => {
  const lib = LIB(), ctx = ctxFor(() => "1 - 25 of 14,388" + hit(1000001, "Heat [blu-ray]") + hit(1000002, "Diva"));
  const [t] = await plan(lib, ctx);
  assert.equal(t.pages, 576);
  assert.deepEqual((await page(lib, t, 1, ctx)).map((r) => [r.id, r.f, r.title]), [["b1000001", "b", "Heat"], ["b1000002", "d", "Diva"]]);
  assert.equal(lib._ck, "JSESSIONID=abc");
});
test("an empty page in the middle of the list ends the copy; an empty last page is fine", async () => {
  const ctx = ctxFor(() => "<html>no list here</html>"), t = { f: "d", pages: 576, count: 14388 };
  await assert.rejects(page(LIB(), t, 300, ctx), (e) => e.over === true);
  assert.deepEqual(await page(LIB(), t, 576, ctx), []);
});
test("a union catalog of half a million is not started", async () => {
  await assert.rejects(plan(LIB(), ctxFor(() => "1 - 25 of 519,218")), /too big/);
});
test("no reader pretends to be a browser", async () => {
  const ctx = ctxFor(() => "1 - 25 of 30" + hit(1000001, "Heat"));
  await plan(LIB(), ctx);
  assert.equal(Object.keys(ctx.seen[0].init.headers).some((h) => /user-agent/i.test(h)), false);
  for (const f of fs.readdirSync(new URL("../readers/", import.meta.url)).filter((f) => f.endsWith(".mjs") && !f.startsWith("try")))
    assert.doesNotMatch(fs.readFileSync(new URL("../readers/" + f, import.meta.url), "utf8"), /"[^"\n]*(Macintosh|Windows NT|AppleWebKit|Safari\/|Chrome\/|Firefox\/)[^"\n]*"/, f);
});
