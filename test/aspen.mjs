// Aspen reader against canned Search API answers. No live catalog is contacted.
import assert from "node:assert/strict";
import test from "node:test";
import { libFromUrl, plan, page, recordTemplate, libraryName, evidence as readerEvidence } from "../readers/aspen.mjs";
import { evidence } from "../readers/evidence.mjs";

const LIB = libFromUrl("https://roxbury.aspendiscovery.org/?browseCategory=x");

function jsonRes(obj, status = 200) {
  return { ok: status >= 200 && status < 300, status, async text() { return typeof obj === "string" ? obj : JSON.stringify(obj); } };
}
function resWith(body, status = 200, headers = {}) {
  const h = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { ok: status >= 200 && status < 300, status, headers: { get: k => h.get(String(k).toLowerCase()) ?? null }, async text() { return body; } };
}
function ctxFor(handler) {
  const calls = [];
  return { calls, log() {}, async fetch(url, init) { calls.push(url); return handler(url, init); } };
}
const facets = {
  format: {
    list: {
      Book: { value: "Book", count: 100 },
      DVD: { value: "DVD", count: 120 },
      "Blu-ray": { value: "Blu-ray", count: 40 },
      "4K Ultra HD": { value: "4K Ultra HD", count: 10 },
      "Blu-ray + DVD": { value: "Blu-ray + DVD", count: 5 },
      "PlayStation 5": { value: "PlayStation 5", count: 8 },
      "0#Video Game": { value: "0#Video Game", count: 3 },
    },
  },
};
function searchBody(url) {
  const u = new URL(url);
  const filter = u.searchParams.getAll("filter[]").join(" ");
  const lookfor = u.searchParams.get("lookfor");
  if (lookfor === "*:*" && !filter) {
    return { recordCount: 286, paging: { itemsPerPage: 25, totalItems: 286, totalPages: 12 }, facetSet: facets };
  }
  const row = {
    id: "gw-alien", title_short: "Alien [videorecording] : Covenant", subtitle_display: "",
    publishDateSort: "2017", format: ["Blu-ray", "DVD"], topic_facet: ["0#Science fiction films", "Horror films"],
    total_holds: "6",
  };
  if (filter.includes("available_at")) row.available_at = ["Main"];
  if (filter.includes("Video Game") || filter.includes("PlayStation")) {
    return { recordCount: 1, recordSet: [{ id: "gw-game", title_display: "Hades / Supergiant", format: ["PlayStation 5"], publishDate: ["2021"], total_holds: 2 }] };
  }
  if (filter.includes("bad/id")) return { recordCount: 1, recordSet: [{ id: "nope/1", title_short: "Skip", format: ["DVD"] }] };
  return { recordCount: 1, paging: { itemsPerPage: 25 }, recordSet: [row] };
}

test("libFromUrl matches the catalog.js id and skips the vendor's own sites", () => {
  assert.equal(LIB.id, "aspen.roxbury.aspendiscovery.org");
  assert.equal(LIB.host, "roxbury.aspendiscovery.org");
  assert.equal(LIB.base, "https://roxbury.aspendiscovery.org");
  assert.equal(libFromUrl("https://www.catalog.example.org/Search/Results?lookfor=alien").id, "aspen.catalog.example.org");
  assert.equal(libFromUrl("http://catalog.example.org/GroupedWork/abc").base, "https://catalog.example.org");
  assert.equal(libFromUrl("https://www.example.org/").base, "https://www.example.org");
  assert.equal(libFromUrl("https://wwpl.oslri.net/").id, "aspen.catalog.oslri.net");
  assert.equal(libFromUrl("https://wwpl.oslri.net/").base, "https://wwpl.oslri.net");
  assert.equal(libFromUrl("https://catalog.oslri.net/").id, "aspen.catalog.oslri.net");
  assert.equal(libFromUrl("https://www.oslri.net/").id, "aspen.catalog.oslri.net");
  assert.equal(libFromUrl("https://www.oslri.net/").base, "https://oslri.net");
  assert.equal(libFromUrl("https://aspendiscovery.org/"), null);
  assert.equal(libFromUrl("https://help.aspendiscovery.org/"), null);
  assert.equal(libFromUrl("https://community.aspendiscovery.org/"), null);
  assert.equal(libFromUrl("https://dev.aspendiscovery.org/"), null);
  assert.equal(libFromUrl("not a url"), null);
  assert.equal(recordTemplate(LIB), "https://roxbury.aspendiscovery.org/GroupedWork/{id}");
});

test("plan reads format facets, honours the reported page size, and orders Blu-ray before DVD before games", async () => {
  const ctx = ctxFor(url => jsonRes(searchBody(url)));
  const tasks = await plan(LIB, ctx);
  assert.deepEqual(tasks.map(t => t.f), ["b", "b", "b", "d", "g", "g"]);
  assert.deepEqual(tasks.map(t => t.label), ["4K Ultra HD", "Blu-ray", "Blu-ray + DVD", "DVD", "PlayStation 5", "Video Game"]);
  assert.equal(tasks.find(t => t.label === "DVD").pages, Math.ceil(120 / 25));
  assert.equal(tasks.find(t => t.label === "DVD").per, 25);
  assert.equal(new Set(tasks.map(t => t.key)).size, tasks.length);
  assert.equal(ctx.calls.length, 1);
  assert.match(ctx.calls[0], /method=search/);
  assert.match(ctx.calls[0], /lookfor=\*%3A\*|lookfor=\*:?\*/);
  assert.match(ctx.calls[0], /searchSource=local/);
  assert.match(ctx.calls[0], /sort=title/);
});

test("a rejected match-all query is tried once as a star search", async () => {
  const ctx = ctxFor(url => jsonRes(new URL(url).searchParams.get("lookfor") === "*:*"
    ? { recordCount: 0, parseError: true }
    : { recordCount: 4, paging: { itemsPerPage: 50 }, facetSet: { format: { list: [{ value: "DVD", count: 4 }] } } }));
  const tasks = await plan(LIB, ctx);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].label, "DVD");
  assert.equal(ctx.calls.length, 2);
});

test("page maps a grouped work and keeps the real id", async () => {
  const ctx = ctxFor(url => jsonRes(searchBody(url)));
  const tasks = await plan(LIB, ctx);
  const blu = tasks.find(t => t.label === "Blu-ray");
  const rows = await page(LIB, blu, 2, ctx);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "gw-alien");
  assert.equal(rows[0].title, "Alien");
  assert.equal(rows[0].sub, "Covenant");
  assert.equal(rows[0].f, "b");
  assert.equal(rows[0].disc, 2017);
  assert.equal(rows[0].avail, 0);
  assert.equal(rows[0].holds, 6);
  assert.equal(rows[0].subj, "Science fiction films | Horror films");
  assert.match(rows[0].cover, /bookcover\.php\?id=gw-alien/);
  assert.match(ctx.calls.at(-1), /page=2/);
  assert.match(ctx.calls.at(-1), /filter%5B%5D=format%3A%22Blu-ray%22|filter\[\]=format%3A%22Blu-ray%22/);
});

test("available_at marks a copy on the shelf, and an id with a slash is skipped", async () => {
  const ctx = ctxFor(url => {
    const filter = new URL(url).searchParams.getAll("filter[]").join(" ");
    if (filter.includes("DVD")) return jsonRes({ recordSet: [{ id: "ok", title_short: "Ok", format: ["DVD"], available_at: ["Main"], publishDate: ["1890", "2001"] }, { id: "bad/id", title_short: "No", format: ["DVD"] }] });
    return jsonRes({ recordCount: 1, paging: { itemsPerPage: 50 }, facetSet: { format: { list: [{ value: "DVD", count: 1 }] } } });
  });
  const [task] = await plan(LIB, ctx);
  const rows = await page(LIB, task, 1, ctx);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].avail, 1);
  assert.equal(rows[0].disc, 2001);
});

test("games take the platform from the format label", async () => {
  const ctx = ctxFor(url => jsonRes(searchBody(url)));
  const tasks = await plan(LIB, ctx);
  const rows = await page(LIB, tasks.find(t => t.label === "PlayStation 5"), 1, ctx);
  assert.equal(rows[0].f, "g");
  assert.equal(rows[0].plat, "PlayStation 5");
  assert.equal(rows[0].title, "Hades");
});

test("format_category is used only when format facets name no discs", async () => {
  const body = {
    recordCount: 9,
    paging: { itemsPerPage: 50 },
    facetSet: { format_category: { list: [{ value: "Movies", count: 9 }, { value: "Books", count: 40 }] } },
  };
  const ctx = ctxFor(url => {
    const filter = new URL(url).searchParams.getAll("filter[]").join(" ");
    if (!filter) return jsonRes(body);
    return jsonRes({ recordSet: [
      { id: "film", title_short: "Arrival", format: ["Blu-ray"] },
      { id: "book", title_short: "Dune", format: ["Book"] },
    ] });
  });
  const tasks = await plan(LIB, ctx);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].classify, true);
  const rows = await page(LIB, tasks[0], 1, ctx);
  assert.deepEqual(rows.map(r => [r.id, r.f]), [["film", "b"]]);
});

test("an HTML bot wall is a permanent failure, including HTTP 200", async () => {
  const wall = ctxFor(() => jsonRes("<html><title>Just a moment...</title>Checking your browser</html>"));
  await assert.rejects(() => plan(LIB, wall), e => e.permanent === true && /bot wall/.test(e.message));
  const denied = ctxFor(() => jsonRes("nope", 403));
  await assert.rejects(() => plan(LIB, denied), e => e.permanent === true && /bot wall/.test(e.message));
  const allow = ctxFor(() => jsonRes("<h1>Forbidden</h1><p>API requests from 203.0.113.5 are forbidden.</p>", 403));
  await assert.rejects(() => plan(LIB, allow), e => e.permanent === true && e.message.startsWith("aspen catalog refused this address"));
  const html = ctxFor(() => jsonRes("<html>maintenance</html>"));
  await assert.rejects(() => plan(LIB, html), e => !e.permanent && /not JSON/.test(e.message));
});

test("a refused address carries the status, headers and body in the message and the log", async () => {
  const body = "Forbidden API requests from 203.0.113.5 are forbidden.";
  const ctx = ctxFor(() => resWith(body, 403, { server: "cloudflare", "retry-after": "9", "cf-ray": "8f1a2b3c4d5e" }));
  ctx.logs = [];
  ctx.log = m => ctx.logs.push(m);
  await assert.rejects(() => plan(LIB, ctx), e => {
    assert.equal(e.permanent, true);
    assert.equal(e.status, 403);
    assert.match(e.message, /^aspen catalog refused this address \[status 403; server cloudflare; retry-after 9; cf-ray 8f1a2b3c4d5e; body: "Forbidden API requests from <address> are forbidden\."\]$/);
    return true;
  });
  assert.ok(ctx.logs.some(m => /refused, reading the public search pages instead \[status 403; server cloudflare; retry-after 9; cf-ray 8f1a2b3c4d5e; body: "Forbidden/.test(m)), "the log line carries the same evidence");
});

test("a bot wall carries the status, present headers and body, and invents no absent header", async () => {
  const body = "<html><head><title>Attention Required! | Cloudflare</title></head><body>Sorry, you have been blocked</body></html>";
  const denied = ctxFor(() => resWith(body, 403, { server: "cloudflare", "cf-ray": "9abc123" }));
  await assert.rejects(() => plan(LIB, denied), e => {
    assert.equal(e.permanent, true);
    assert.match(e.message, /^aspen catalog answered with a bot wall \[status 403; server cloudflare; cf-ray 9abc123; body: "<html>/);
    assert.ok(!/retry-after/.test(e.message), "no retry-after header was sent");
    return true;
  });
  const challenge = ctxFor(() => resWith("<html><title>Just a moment...</title>Checking your browser before accessing</html>", 200, { server: "cloudflare" }));
  await assert.rejects(() => plan(LIB, challenge), e => {
    assert.equal(e.permanent, true);
    assert.match(e.message, /^aspen catalog answered with a bot wall \[status 200; server cloudflare; body: "<html>/);
    assert.ok(!/cf-ray/.test(e.message), "no cf-ray header was sent");
    return true;
  });
});

test("evidence() names the present headers in a fixed order and invents none", () => {
  const h = (map) => ({ get: k => map[k] ?? null });
  assert.equal(evidence(403, h({ "cf-ray": "8f1a\t2b3c", "retry-after": "  ", server: "  cloudflare  " }), " Forbidden\n API requests "),
    ' [status 403; server cloudflare; cf-ray 8f1a 2b3c; body: "Forbidden API requests"]');
  assert.equal(evidence(200, h({}), ""), " [status 200]");
  assert.equal(evidence(null, null, null), "");
  assert.equal(evidence(403, null, 'say "hi"'), ' [status 403; body: "say \'hi\'"]');
});

test("evidence() collapses whitespace and caps the body at 200 characters", () => {
  const suffix = evidence(503, null, "  " + "a\n\t b  ".repeat(80) + "  ");
  const excerpt = suffix.match(/body: "(.*)"\]$/)[1];
  assert.equal(excerpt.length, 200);
  assert.ok(!/\s{2}|[\n\t]/.test(excerpt), "whitespace runs collapsed and trimmed");
});

test("evidence() redacts an IPv4 address in the body", () => {
  assert.equal(evidence(403, null, "API requests from 203.0.113.5 are forbidden."),
    ' [status 403; body: "API requests from <address> are forbidden."]');
});

test("evidence() redacts IPv6 addresses in the common forms", () => {
  assert.equal(evidence(403, null, "blocked 2001:db8:8f::1 today"), ' [status 403; body: "blocked <address> today"]');
  assert.equal(evidence(403, null, "mapped ::ffff:192.168.0.1 here"), ' [status 403; body: "mapped <address> here"]');
  assert.equal(evidence(403, null, "full 2001:0db8:0000:0000:0000:ff00:0042:8329 x"), ' [status 403; body: "full <address> x"]');
  assert.equal(evidence(403, null, "compressed 2001:db8::8a2e:370:7334 x"), ' [status 403; body: "compressed <address> x"]');
  assert.equal(evidence(403, null, "time 12:34:56 and refs aa:bb:cc"), ' [status 403; body: "time 12:34:56 and refs aa:bb:cc"]');
});

test("evidence() leaves a body with no address unchanged", () => {
  assert.equal(evidence(500, null, "the catalog did not answer"), ' [status 500; body: "the catalog did not answer"]');
});

test("evidence() does not redact a dotted version string", () => {
  assert.equal(evidence(503, null, "Aspen 26.10.00.47 answered"), ' [status 503; body: "Aspen 26.10.00.47 answered"]');
});

// The reader keeps its own copy of the formatter; this pins the two together so either one drifting is a failure.
const hdr = obj => new Map(Object.entries(obj));
const PARITY = [
  ["an IPv4 body", [502, null, "gateway 203.0.113.9 refused"]],
  ["a compressed IPv6 body", [502, null, "gateway 2001:db8::1 refused"]],
  ["a body over 200 characters", [500, null, "x".repeat(240) + " tail"]],
  ["a body with no address", [503, hdr({ server: "Apache" }), "the catalog did not answer"]],
  ["absent headers", [429, null, ""]],
  ["a retry-after and cf-ray pair", [429, hdr({ "retry-after": " 120 ", "cf-ray": "8f9d0c0" }), "slow down"]],
];
test("evidence() in the reader matches the exported copy", () => {
  for (const [name, [status, headers, body]] of PARITY) {
    assert.deepEqual(readerEvidence(status, headers, body), evidence(status, headers, body), name);
  }
});

test("libraryName reads a title that names the library and ignores a wall", async () => {
  const ok = ctxFor(() => jsonRes("<html><title>Catalog | Roxbury Public Library</title></html>"));
  assert.equal(await libraryName(LIB, ok), "Roxbury Public Library");
  const wall = ctxFor(() => jsonRes("<html><title>Just a moment...</title>cloudflare</html>"));
  assert.equal(await libraryName(LIB, wall), "");
  const down = ctxFor(() => { throw Object.assign(new Error("HTTP 403"), { permanent: true }); });
  assert.equal(await libraryName(LIB, down), "");
});

// ---- page mode: the public Search/Results pages, used when /API/ answers 403 --------------------------------
const PAGE_LIB = libFromUrl("https://wwpl.oslri.net/");
const WORK_A = "cc9006f3-1111-2222-3333-444455556666-eng", WORK_B = "aaaa1111-2222-3333-4444-555566667777-eng";
const FACET_HTML = `<html><body>
  <a href="/Search/Results?lookfor=*%3A*&searchIndex=Keyword&searchSource=local&filter%5B%5D=format%3A%22Blu-ray%22">Blu-ray</a>
  <a href="/Search/Results?lookfor=*%3A*&searchIndex=Keyword&searchSource=local&filter%5B%5D=format%3A%22DVD%22">DVD</a>
  <a href="/Search/Results?lookfor=*%3A*&searchIndex=Keyword&searchSource=local&filter%5B%5D=format%3A%22Video+Game%22">Video Game</a>
  <a href="/Search/Results?lookfor=*%3A*&searchIndex=Keyword&searchSource=local&filter%5B%5D=format%3A%22Book%22">Book</a></body></html>`;
const NO_FORMAT_HTML = `<html><body><p>No format facets here</p>
  <a href="/Search/Results?lookfor=*%3A*&searchIndex=Keyword&searchSource=local&filter%5B%5D=format_category%3A%22Movies%22">Movies</a></body></html>`;
const ROW_ONLY_HTML = `<html><body>
  <a href="/Record/439212?searchId=1" class="result-title notranslate">Some Film</a>
  <a class="btn btn-xs btn-primary btn-wrap" href="/Record/439212" aria-label="View DVD">DVD</a></body></html>`;
const ONE_LABEL_HTML = `<html><body>
  <a href="/Search/Results?lookfor=*%3A*&searchIndex=Keyword&searchSource=local&filter%5B%5D=format%3A%22Blu-ray%22">Blu-ray</a></body></html>`;
const DVD_ONLY_HTML = `<html><body>
  <a href="/Search/Results?lookfor=*%3A*&searchIndex=Keyword&searchSource=local&filter%5B%5D=format%3A%22DVD%22">DVD</a></body></html>`;
const WALL_HTML = `<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><h1>cloudflare</h1></body></html>`;
const rss = (desc, ...items) => `<?xml version="1.0"?><rss version="2.0"><channel><title>West Warwick Public Library</title>${desc ? `<description>${desc}</description>` : ""}${items.join("")}</channel></rss>`;
const item = (title, id, date, author = "Someone") => `<item><title>${title}</title><link>https://wwpl.oslri.net/GroupedWork/${id}</link><author>${author}</author><pubDate>${date}</pubDate><description>&lt;img src="https://wwpl.oslri.net/bookcover.php?id=${id}&amp;size=small&amp;type=grouped_work"&gt;</description></item>`;
const RSS_BLU = rss("", item("Dune", WORK_A, "01 Jan 2022 00:00:00 GMT", "Frank Herbert"), item("Dune : Part Two", WORK_B, "2024"));
const RSS_DVD = rss("", item("Dune", WORK_A, "2022"));
const RSS_GAME = rss("", item("Hades", "game-1-eng", "2021"));
const RSS_EMPTY = rss("");

function pageCtx({ vg = false, facetsHtml = FACET_HTML, adminApi = false } = {}) {
  return ctxFor(url => {
    const u = new URL(url);
    if (u.pathname.startsWith("/API/")) {
      if (adminApi) return jsonRes({ recordCount: 1, paging: { itemsPerPage: 20 }, facetSet: { format: { list: [{ value: "DVD", count: 1 }] } } });
      return jsonRes("<h1>Forbidden</h1><p>API requests from 203.0.113.5 are forbidden.</p>", 403);
    }
    if (u.pathname === "/Search/Results") {
      const filter = u.searchParams.getAll("filter[]").join(" ");
      const label = (filter.match(/"([^"]+)"/) || [])[1] || "";
      if (u.searchParams.get("view") === "rss") {
        if (label === "Blu-ray") return jsonRes(RSS_BLU);
        if (label === "DVD") return jsonRes(RSS_DVD);
        if (label === "Video Game") return jsonRes(vg ? RSS_GAME : RSS_EMPTY);
        return jsonRes(RSS_EMPTY);
      }
      return jsonRes(facetsHtml);
    }
    return jsonRes("<html><title>West Warwick Public Library</title></html>");
  });
}

// custom paging fixture: pages[n] is the RSS body for that page, all labels use it
function pagingCtx(pages, facetsHtml = ONE_LABEL_HTML) {
  const ctx = ctxFor(url => {
    const u = new URL(url);
    if (u.pathname.startsWith("/API/")) return jsonRes("<h1>Forbidden</h1><p>API requests from 203.0.113.5 are forbidden.</p>", 403);
    if (u.pathname === "/Search/Results") {
      if (u.searchParams.get("view") === "rss") return jsonRes(pages[+u.searchParams.get("page")] || RSS_EMPTY);
      return jsonRes(facetsHtml);
    }
    return jsonRes("<html><title>West Warwick Public Library</title></html>");
  });
  ctx.logs = [];
  ctx.log = m => ctx.logs.push(m);
  return ctx;
}

test("page mode: a 403 from the API falls back to the search page facet", async () => {
  const ctx = pageCtx();
  const tasks = await plan(PAGE_LIB, ctx);
  assert.deepEqual(tasks.map(t => [t.f, t.label, t.mode, t.pages]), [["b", "Blu-ray", "page", 400], ["d", "DVD", "page", 400]]);
  assert.equal(tasks[0].count, undefined);
  assert.equal(ctx.calls[0], "https://wwpl.oslri.net/API/SearchAPI?method=search&lookfor=*%3A*&searchIndex=Keyword&searchSource=local&pageSize=50&page=1&sort=title");
  assert.match(ctx.calls[1], /\/Search\/Results\?.*lookfor=\*%3A\*/);
  assert.match(ctx.calls[1], /sort=title/);
  assert.equal(ctx.calls.filter(c => /view=rss/.test(c)).length, 4);   // one page-1 probe per label, no count pages
  assert.ok(!ctx.calls.some(c => /filter/.test(c) && !/view=rss/.test(c)), "no filtered HTML count requests");
  assert.match(ctx.calls.find(c => /view=rss/.test(c) && /Blu-ray/.test(c)), /filter%5B%5D=format%3A%22Blu-ray%22/);
});

test("page mode: rows carry the grouped-work id, subtitle, year, cover and unknown availability", async () => {
  const ctx = pageCtx({ vg: true });
  const tasks = await plan(PAGE_LIB, ctx);
  const rows = await page(PAGE_LIB, tasks[0], 1, ctx);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    id: WORK_A, title: "Dune", sub: "", f: "b", disc: 2022,
    cover: `https://wwpl.oslri.net/bookcover.php?id=${WORK_A}&size=medium&type=grouped_work`,
    avail: 0, holds: 0, subj: "", plat: "",
  });
  assert.equal(rows[1].id, WORK_B);
  assert.equal(rows[1].title, "Dune");
  assert.equal(rows[1].sub, "Part Two");
  assert.equal(rows[1].disc, 2024);
});

test("page mode: a game keeps its format and the task label", async () => {
  const ctx = pageCtx({ vg: true });
  const tasks = await plan(PAGE_LIB, ctx);
  assert.deepEqual(tasks.map(t => t.f), ["b", "d", "g"]);
  const rows = await page(PAGE_LIB, tasks[2], 1, ctx);
  assert.equal(rows[0].f, "g");
  assert.equal(rows[0].plat, "Video Game");
  assert.equal(rows[0].id, "game-1-eng");
});

test("page mode: no facet at all falls back to the fixed labels, and empty pages drop them", async () => {
  const ctx = pageCtx({ facetsHtml: NO_FORMAT_HTML });
  const tasks = await plan(PAGE_LIB, ctx);
  assert.deepEqual(tasks.map(t => [t.f, t.label]), [["b", "Blu-ray"], ["d", "DVD"]]);   // Video Game page is empty
});

test("page mode: format badges on result rows are discovered too", async () => {
  const ctx = pageCtx({ facetsHtml: ROW_ONLY_HTML });
  const tasks = await plan(PAGE_LIB, ctx);
  assert.deepEqual(tasks.map(t => [t.f, t.label]), [["b", "Blu-ray"], ["d", "DVD"]]);   // fixed labels are unioned in
  assert.match(ctx.calls.find(c => /view=rss/.test(c) && /DVD/.test(c)), /filter%5B%5D=format%3A%22DVD%22/);
});

test("page mode: a match-all page that names only DVD still probes the fixed formats", async () => {
  const ctx = pageCtx({ facetsHtml: DVD_ONLY_HTML });
  const tasks = await plan(PAGE_LIB, ctx);
  assert.deepEqual(tasks.map(t => [t.f, t.label]), [["b", "Blu-ray"], ["d", "DVD"]]);   // Blu-Ray and Video Game answered empty
  const asked = ctx.calls.filter(c => /view=rss/.test(c)).map(c => decodeURIComponent(c.replace(/\+/g, " ")));
  for (const label of ["Blu-Ray", "Blu-ray", "DVD", "Video Game"]) {
    assert.ok(asked.some(c => c.includes(`format:"${label}"`)), label);
  }
});

test("page mode: pages until an empty page, then stops requesting", async () => {
  const ctx = pagingCtx({
    1: rss("", item("A", "id-a-eng", "2020"), item("B", "id-b-eng", "2021")),
    2: rss("", item("C", "id-c-eng", "2022")),
    3: RSS_EMPTY,
  });
  const [task] = await plan(PAGE_LIB, ctx);
  assert.equal((await page(PAGE_LIB, task, 1, ctx)).length, 2);
  assert.equal((await page(PAGE_LIB, task, 2, ctx)).length, 1);
  assert.deepEqual(await page(PAGE_LIB, task, 3, ctx), []);
  const before = ctx.calls.length;
  assert.deepEqual(await page(PAGE_LIB, task, 4, ctx), []);
  assert.equal(ctx.calls.length, before, "no request after the empty page");
  assert.ok(ctx.logs.some(m => /page 3 was empty/.test(m)));
});

test("page mode: page 2 repeating page 1 is a retryable failure, not a short shelf", async () => {
  const same = rss("", item("A", "id-a-eng", "2020"), item("B", "id-b-eng", "2021"));
  const ctx = pagingCtx({ 1: same, 2: same, 3: same });
  const [task] = await plan(PAGE_LIB, ctx);
  assert.equal((await page(PAGE_LIB, task, 1, ctx)).length, 2);
  await assert.rejects(
    () => page(PAGE_LIB, task, 2, ctx),
    e => e instanceof Error && !e.permanent && /page 2 repeated page 1/.test(e.message),
  );
});

test("page mode: a later page that adds no new ids ends the task", async () => {
  const ab = rss("", item("A", "id-a-eng", "2020"), item("B", "id-b-eng", "2021"));
  const ctx = pagingCtx({ 1: ab, 2: rss("", item("C", "id-c-eng", "2022")), 3: ab });
  const [task] = await plan(PAGE_LIB, ctx);
  assert.equal((await page(PAGE_LIB, task, 1, ctx)).length, 2);
  assert.equal((await page(PAGE_LIB, task, 2, ctx)).length, 1);
  assert.deepEqual(await page(PAGE_LIB, task, 3, ctx), []);
  const before = ctx.calls.length;
  assert.deepEqual(await page(PAGE_LIB, task, 4, ctx), []);
  assert.equal(ctx.calls.length, before, "no request after the repeated page");
  assert.ok(ctx.logs.some(m => /page 3 added no new ids/.test(m)));
});

test("page mode: an empty page is an empty result, not a failure", async () => {
  const ctx = pagingCtx({ 1: RSS_BLU });
  const [task] = await plan(PAGE_LIB, ctx);
  assert.deepEqual(await page(PAGE_LIB, task, 9, ctx), []);
  assert.ok(ctx.logs.some(m => /page 9 was empty/.test(m)));
});

test("page mode: fresh titles at the cap are a permanent failure that names label, page and cap", async () => {
  const ctx = pagingCtx({
    1: rss("", item("A", "id-a-eng", "2020")),
    400: rss("", item("B", "id-b-eng", "2021")),
  });
  const [task] = await plan(PAGE_LIB, ctx);
  assert.equal((await page(PAGE_LIB, task, 1, ctx)).length, 1);
  await assert.rejects(
    () => page(PAGE_LIB, task, task.pages, ctx),
    e => e instanceof Error && e.permanent === true
      && e.message.includes("Blu-ray") && e.message.includes(`page ${task.pages}`) && e.message.includes(`${task.pages}-page cap`),
  );
});

test("page mode: an empty page before the cap still ends the task normally", async () => {
  const ctx = pagingCtx({ 1: RSS_BLU });
  const [task] = await plan(PAGE_LIB, ctx);
  assert.equal((await page(PAGE_LIB, task, 1, ctx)).length, 2);
  assert.deepEqual(await page(PAGE_LIB, task, task.pages - 1, ctx), []);
  assert.ok(ctx.logs.some(m => new RegExp(`page ${task.pages - 1} was empty`).test(m)));
});

test("page mode: a plan made with a different cap fails before any fetch", async () => {
  const ctx = pagingCtx({ 1: RSS_BLU });
  const [task] = await plan(PAGE_LIB, ctx);
  const stale = { ...task, pages: task.pages - 1 };
  const before = ctx.calls.length;
  await assert.rejects(
    () => page(PAGE_LIB, stale, 1, ctx),
    e => e instanceof Error && e.permanent === true && /different page cap/.test(e.message),
  );
  assert.equal(ctx.calls.length, before, "no fetch on a stale plan");
});

test("page mode: a bot wall after the refusal is permanent and never read as an empty catalog", async () => {
  const wall = ctxFor(url => /\/API\//.test(url) ? jsonRes("<h1>Forbidden</h1><p>API requests from 203.0.113.5 are forbidden.</p>", 403) : jsonRes(WALL_HTML));
  await assert.rejects(() => plan(PAGE_LIB, wall), e => e.permanent === true && /bot wall/.test(e.message));
});

test("a 429 on the API does not fall back to the pages", async () => {
  const busy = ctxFor(() => jsonRes("busy", 429));
  await assert.rejects(() => plan(PAGE_LIB, busy), e => !e.permanent && /429/.test(e.message));
  assert.equal(busy.calls.length, 1);
  assert.match(busy.calls[0], /\/API\//);
});

test("a working API keeps the API path and never asks for a search page", async () => {
  const ctx = pageCtx({ adminApi: true });
  const tasks = await plan(PAGE_LIB, ctx);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].mode, undefined);
  assert.equal(ctx.calls.length, 1);
});
