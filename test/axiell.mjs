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
const detail = (id, n, label = "Available", holds = 2) => `<span class="arena-record-id">${id}</span><div class="arena-summaryLoans">
  <div class="arena-availsummary-loans"><span class="arena-field">${label}:</span> <span class="arena-value">${n}</span></div>
  <div class="arena-availsummary-available">Loans this year: 9</div>
  <div class="arena-availsummary-reservations"><span class="arena-value">${holds}</span></div></div>`;
const fixture = fn => ({ fetch: async url => new Response(fn(new URL(url))) });
const key = "p_r_p_arena_urn:arena_";

test("links use the portal root and a stable public record id", () => {
  assert.equal(lib.id, "axiell.beds-arena.culturalservices.net");
  assert.deepEqual(libFromUrl(base + "/results;jsessionid=old?p_auth=old"), lib);
  assert.equal(libFromUrl("file:///tmp/page"), null);
  assert.equal(libFromUrl("https://user:pass@catalog.example.org/"), null);
  assert.equal(libFromUrl("https://localhost/"), null);
  assert.deepEqual(libFromUrl("http://stadtbibliothek.freiburg.de/suche"), libFromUrl("https://www.stadtbibliothek.freiburg.de/"));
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

// The German portals report the actual count in a message and a hidden zero beside the sort control.
for (const [name, url, count, label, message] of [
  ["Bedfordshire", base + "/search", 727, "Available", ""],
  ["Hagen", "https://hagen.arena.axiell.de/suche", 2046, "Verfügbar", "Ihre Suche"],
  ["Freiburg", "https://www.stadtbibliothek.freiburg.de/suche", 5464, "Ausleihbar", 'Ihre Suche nach "*"'],
]) {
  const site = libFromUrl(url), origin = new URL(url).origin;
  const results = (n, rows) => message ?
    `<span class="feedbackPanelINFO">${message} hat ${n} Treffer ergeben.</span>` + list(0, rows) : list(n, rows);
  const ids = Array.from({ length: count }, (_, i) => {
    const num = String(i * 97 % count).padStart(8, "0");
    return message ? num + "-abcd-4abc-8def-000000000000" : "BX" + num;
  });

  test(name + ": public DVD search, availability, reservations and stable covers", async () => {
    assert.deepEqual(libFromUrl(origin), site);
    assert.deepEqual(libFromUrl(site.base + "/results;jsessionid=old?p_auth=old"), site);
    const cover = "/o/arena-portlet/portletResources?resource=resourceCover&portalSiteId=1&recordId=" + ids[0] + "&agencyName=test&width=0&height=0";
    const ctx = fixture(u => {
      const id = u.searchParams.get(key + "search_item_id");
      if (id) {
        assert.equal(u.origin + u.pathname, site.base + "/results");
        return detail(id, id === ids[0] ? 2 : 0, label, id === ids[1] ? 1 : 0);
      }
      assert.equal(u.origin + u.pathname, url);
      assert.equal(u.searchParams.get(key + "facet_queries"), "mediaClass_facet=dvd");
      return results(3, [
        row(ids[0], "Stolz &amp; Eigensinn", "", cover.replaceAll("&", "&amp;")),
        row(ids[1], "Die Odyssee", "", cover),   // wrong record
        row(ids[2], "Knives out", "", cover.replace(ids[0], ids[2]) + "&p_auth=old"),
      ]);
    });
    const [t] = await plan(site, ctx);
    const rows = await page(site, t, 1, ctx);
    assert.equal(rows[0].title, "Stolz & Eigensinn");
    assert.deepEqual(rows.map(r => [r.avail, r.holds, r.cover]), [[1, 0, origin + cover], [0, 1, ""], [0, 0, ""]]);
    assert.doesNotMatch(JSON.stringify(t), /p_auth|jsessionid|back_url/);
  });

  test(name + ": copy " + count + " DVDs, resuming between out-of-order batches without gaps", async () => {
    let searches = 0, details = 0;
    const ctx = fixture(u => {
      const item = u.searchParams.get(key + "search_item_id");
      if (item) { details++; return detail(item, 1, label, 0); }
      const q = u.searchParams.get(key + "search_query");
      assert.ok(u.href.length < 1500);
      searches++;
      const [, lo, hi] = q.match(/\[(\S+) TO (\S+)\]/) || ["", "*", "*"];
      const skip = new Set(q.split(" NOT recordControlNumber:(")[1]?.slice(0, -1).split(" OR "));
      const left = ids.filter(id => !skip.has(id) && (lo === "*" || id >= lo) && (hi === "*" || id <= hi));
      return results(left.length, left.slice(0, 20).map(id => row(id, "DVD", "")));
    });
    let [t] = await plan(site, ctx);
    assert.equal(t.count, count);
    assert.equal(t.pages, Math.ceil(count / 3));
    const got = [];
    for (let n = 1; n <= t.pages; n += 2) {
      const batch = [n + 1, n].filter(i => i <= t.pages);
      got.push(...(await Promise.all(batch.map(i => page(site, t, i, ctx)))).flat().map(r => r.id));
      if (n % 100 === 7) t = JSON.parse(JSON.stringify(t));
    }
    assert.deepEqual(got.sort(), ids.sort());
    assert.equal(details, count);
    assert.ok(searches < count / 8, searches + " searches");
  });
}

test("German season labels keep a series matchable and separate the seasons", async () => {
  const ctx = fixture(() => list(3, [row("A", "Babylon Berlin. Staffel 5"), row("B", "Landman. Staffel 2"), row("C", "Die Staffel")]));
  const [t] = await plan(lib, ctx);
  assert.deepEqual((await page(lib, t, 1, ctx)).map(r => [r.title, r.sub]), [["Babylon Berlin", "Staffel 5"], ["Landman", "Staffel 2"], ["Die Staffel", ""]]);
});

test("a search that shrinks or grows during the copy cannot silently lose records", async () => {
  for (const remaining of [[], [row("B"), row("C")]]) {
    const [t] = await plan(lib, fixture(() => list(2, [row("A")])));
    await assert.rejects(page(lib, t, 2, fixture(() => list(remaining.length, remaining))), /total/);
  }
});

test("an empty search, a bad answer, a repeated page or the wrong holding cannot become a partial copy", async () => {
  assert.deepEqual(await plan(lib, fixture(() => list(0, []))), []);
  await assert.rejects(plan(lib, fixture(() => "Sign in")), /result count/);
  for (const status of [403, 429]) await assert.rejects(plan(lib, { fetch: async () => new Response("", { status }) }), new RegExp(String(status)));
  await assert.rejects(plan(lib, fixture(() => list(2, [row("A"), row("A")]))), /Duplicate/);
  await assert.rejects(plan(lib, fixture(() => list(1, [row("A OR *")]))), /Unexpected/);
  const [t] = await plan(lib, fixture(() => list(2, [row("A")])));
  await assert.rejects(page(lib, t, 2, fixture(() => list(1, [row("A")]))), /repeated/);
  const [lazy] = await plan(lib, fixture(() => list(1, [row("A", "One", "")])));
  await assert.rejects(page(lib, lazy, 1, fixture(() => detail("B", 1))), /availability/);
  await assert.rejects(page(lib, lazy, 1, fixture(() => detail("A", 1, "Loans this year"))), /availability/);
  await assert.rejects(page(lib, lazy, 1, fixture(() => detail("A", 1, "Available", "?"))), /reservation/);
  assert.equal((await page(lib, lazy, 1, fixture(() => detail("A", 0, "Verf&uuml;gbar"))))[0].avail, 0);
});

// A copy takes days, and a library keeps buying and withdrawing DVDs.
const ids100 = Array.from({ length: 100 }, (_, i) => "R" + String(i).padStart(4, "0"));
const shelf = (state, gone = new Set()) => fixture(u => {
  const item = u.searchParams.get(key + "search_item_id");
  if (item) return gone.has(item) ? "<p>Not found</p>" : detail(item, 1);
  const q = u.searchParams.get(key + "search_query"), [, lo, hi] = q.match(/\[(\S+) TO (\S+)\]/) || ["", "*", "*"];
  const skip = new Set(q.split(" NOT recordControlNumber:(")[1]?.slice(0, -1).split(" OR "));
  const left = state.ids.filter(id => !skip.has(id) && (lo === "*" || id >= lo) && (hi === "*" || id <= hi));
  return list(left.length, left.slice(0, 20).map(id => row(id, "DVD", "")));
});
async function copy(ctx, state, change, at = 10) {
  const [t] = await plan(lib, ctx), got = [];
  for (let n = 1; n <= t.pages; n++) {
    if (n === at) change(state);
    for (let pass = 0; ; pass++) try { got.push(...await page(lib, t, n, ctx)); break; } catch (e) { if (pass) throw e; }
  }
  return got.map(r => r.id);
}

test("a DVD added or withdrawn during the copy does not spoil it", async () => {
  const more = { ids: [...ids100] };
  const a = await copy(shelf(more), more, s => s.ids.push("R9998", "R9999"));
  assert.ok(a.length >= 100 && new Set(a).size === a.length);
  const less = { ids: [...ids100] };
  const b = await copy(shelf(less), less, s => { s.ids = s.ids.filter(id => id !== "R0090" && id !== "R0095"); });
  assert.equal(b.length, 98);
  const gone = new Set(["R0003"]), same = { ids: [...ids100] };
  const c = await copy(shelf(same, gone), same, () => {});
  assert.deepEqual(c.sort(), ids100.filter(id => id !== "R0003"));
});

test("more than 2% missing still fails the copy", async () => {
  const less = { ids: [...ids100] };
  await assert.rejects(copy(shelf(less), less, s => { s.ids = s.ids.slice(0, 60); }), /total/);
  const same = { ids: [...ids100] };
  await assert.rejects(copy(shelf(same, new Set(["R0001", "R0002", "R0003"])), same, () => {}), /availability/);
});
