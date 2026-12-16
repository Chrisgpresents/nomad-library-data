// Reduced Arena markup. No live catalog, session ids or saved HTML.
import test from "node:test";
import assert from "node:assert/strict";
import { libFromUrl, plan, page, recordTemplate } from "../readers/axiell.mjs";

const base = "https://beds-arena.culturalservices.net/web/arena";
const lib = libFromUrl(base + "/search");
const row = (id, title = "Knives out", status = "arena-available", image = "/indicator.gif") =>
  `<div class="arena-record-container arena-library-record"><span class="arena-record-id">${id}</span>
  <div class="arena-record-cover"><img src="${image}"></div>
  <div class="arena-record-title"><a href="/results?back_url=old"><span>${title}</span></a></div>
  <div class="arena-record-year"><span class="arena-field">Year:</span><span class="arena-value">2020</span></div>
  <div class="arena-record-media"><span class="arena-value">DVD</span></div>
  ${status ? `<div class="arena-record-availability"><span class="${status}"></span></div>` : '<div class="arena-record-right"><img alt="Loading..."></div>'}</div>`;
const list = (n, rows) => `<!--Sort according to--> <span style="display:none">${n}</span>` + rows.join("");
const detail = (id, n) => `<span class="arena-record-id">${id}</span><div class="arena-summaryLoans">
  <div class="arena-availsummary-loans"><span class="arena-field">Available:</span> <span class="arena-value">${n}</span></div>
  <div class="arena-availsummary-available">Loans this year: 9</div>
  <div class="arena-availsummary-reservations"><span class="arena-value">2</span></div></div>`;
const fixture = fn => ({ fetch: async url => new Response(fn(new URL(url))) });
const key = "p_r_p_arena_urn:arena_";

test("links use the portal root and a stable public record id", () => {
  assert.equal(lib.id, "axiell.beds-arena.culturalservices.net");
  assert.deepEqual(libFromUrl(base + "/results;jsessionid=old?p_auth=old"), lib);
  assert.equal(libFromUrl("file:///tmp/page"), null);
  assert.equal(libFromUrl("https://lib.example.org/opac/web/town/search").id, "axiell.lib.example.org_opac-web-town");
  const u = new URL(recordTemplate(lib).replace("{id}", "BX00118847"));
  assert.equal(u.origin + u.pathname, base + "/results");
  assert.equal(u.searchParams.get(key + "search_item_id"), "BX00118847");
});

test("one DVD search, inline status, real cover, entity decoding and the last partial page", async () => {
  const queries = [];
  const ctx = fixture(u => {
    const q = u.searchParams.get(key + "search_query");
    queries.push(q);
    assert.equal(u.searchParams.get(key + "facet_queries"), "mediaClass_facet=dvd");
    return q === "*" ? list(3, [row("B1", "Tom &amp; Jerry [DVD] / cast", "arena-available", "/a.jpg"), row("B2", "Alien", "arena-unavailable")]) :
      list(1, [row("B3", "Le Mans &#39;66")]);
  });
  const [t] = await plan(lib, ctx);
  assert.equal(t.count, 3); assert.equal(t.pages, 2);
  const last = await page(lib, t, 2, ctx);
  assert.equal(last[0].title, "Le Mans '66");
  const [a, b] = await page(lib, JSON.parse(JSON.stringify(t)), 1, ctx);
  assert.deepEqual([a.title, a.f, a.disc, a.cover, a.avail], ["Tom & Jerry", "d", 2020, "https://beds-arena.culturalservices.net/a.jpg", 1]);
  assert.equal(b.avail, 0); assert.equal(b.cover, "");
  assert.deepEqual(queries, ["*", "* NOT recordControlNumber:(B1 OR B2)"]);
});

test("lazy status is read from the matching public record, and survives a restart", async () => {
  let calls = 0;
  const ctx = fixture(u => {
    calls++;
    const id = u.searchParams.get(key + "search_item_id");
    return id ? detail(id, id === "A" ? 1 : 0) : list(2, [row("A", "One", ""), row("B", "Two", "")]);
  });
  const [t] = await plan(lib, ctx);
  const rows = await page(lib, t, 1, ctx);
  assert.deepEqual(rows.map(r => [r.avail, r.holds]), [[1, 2], [0, 2]]);
  assert.deepEqual(await page(lib, JSON.parse(JSON.stringify(t)), 1, ctx), rows);
  assert.equal(calls, 3);
  assert.doesNotMatch(JSON.stringify(t), /back_url|indicator/);
});

test("a large search splits into bounded ranges, without missing or repeating ids across slices", async () => {
  const ids = Array.from({ length: 727 }, (_, i) => "BX" + String((i * 97) % 727).padStart(8, "0"));
  let calls = 0;
  const ctx = fixture(u => {
    const q = u.searchParams.get(key + "search_query");
    assert.ok(u.href.length < 1500); calls++;
    const [, lo, hi] = q.match(/\[(\S+) TO (\S+)\]/) || ["", "*", "*"];
    const skip = new Set((q.split(" NOT ")[1] || "").match(/BX\d+/g));
    const left = ids.filter(id => !skip.has(id) && (lo === "*" || id >= lo) && (hi === "*" || id <= hi));
    return list(left.length, left.slice(0, 20).map(id => row(id)));
  });
  let [t] = await plan(lib, ctx);
  const got = [];
  for (let n = 1; n <= t.pages; n += 2) {
    const batch = [n, n + 1].filter(i => i <= t.pages);
    got.push(...(await Promise.all(batch.reverse().map(i => page(lib, t, i, ctx)))).flat().map(r => r.id));
    t = JSON.parse(JSON.stringify(t));
  }
  assert.deepEqual(got.sort(), ids.sort());
  assert.ok(calls < 65);
});

test("an empty search, a bad answer, a repeated page or the wrong holding cannot become a partial copy", async () => {
  assert.deepEqual(await plan(lib, fixture(() => list(0, []))), []);
  await assert.rejects(plan(lib, fixture(() => "Sign in")), /result count/);
  await assert.rejects(plan(lib, { fetch: async () => new Response("", { status: 429 }) }), /429/);
  const [t] = await plan(lib, fixture(() => list(2, [row("A")])));
  await assert.rejects(page(lib, t, 2, fixture(() => list(1, [row("A")]))), /repeated/);
  const [lazy] = await plan(lib, fixture(() => list(1, [row("A", "One", "")])));
  await assert.rejects(page(lib, lazy, 1, fixture(() => detail("B", 1))), /availability/);
});
