// Polaris reader against a fake PowerPAC (search -> process.search redirect -> ajaxResults). No live catalog is contacted.
//   node --test test/polaris.mjs
import assert from "node:assert/strict";
import test from "node:test";

// Fresh module per test: the reader caches limits, parts and sessions per library id.
let n = 0;
const load = () => import("../readers/polaris.mjs?t=" + n++);

const ICONS = { b: ["40", "Blu-ray Disc"], d: ["33", "DVD"], k: ["01", "Book"], g: ["35", "Video Game"] };
// one brief record the way ajaxResults.aspx shows it (cut down to the parts the reader reads)
const block = (cn, title, kind, year = 2020) => `<div class="search__position">
  <a class="nsm-brief-action-link" href="title.aspx?ctx=1.1033.0.0.1&cn=${cn}">${title}</a>
  <img class="c-title-detail-formats__img" src="https://pac.example.org/polaris/themes/shared/formats/formatid${ICONS[kind][0]}.gif" alt="${ICONS[kind][1]}" title="${ICONS[kind][1]}" border="0"/>
  <span class="nsm-brief-label">Publisher, Date:</span><span class="nsm-short-item nsm-e1">Burbank : Studio, ${year}.</span>
  <span class="nsm-brief-label">Available Copies At All Libraries:</span> <span class="nsm-brief-inline-subzone">2 (of 3)</span>
</div>`;
const list = (total, blocks) => `<span class="result-count">1 - ${Math.min(100, total)} of ${total.toLocaleString("en-US")}</span>` + blocks.join("\n");
const menu = (opts) => `<select id="dropdownLimitFilter"><option selected="selected" value="TOM=*">All formats</option>` +
  opts.map(([v, l]) => `<option value="${v.replace(/"/g, "&quot;")}">${l}</option>`).join("") + `</select>`;

// answers: (limit, term, page) -> html fragment
function pac(menuHtml, answers) {
  const calls = [];
  const res = (status, body = "", headers = {}) => ({
    status, ok: status < 300,
    headers: { get: (k) => headers[k.toLowerCase()] ?? null, getSetCookie: () => (headers["set-cookie"] ? [headers["set-cookie"]] : []) },
    async text() { return body; },
  });
  return {
    calls, log() {},
    async fetch(url, init = {}) {
      calls.push(url);
      const u = new URL(url);
      if (/default\.aspx$/i.test(u.pathname)) return res(200, menuHtml);
      if (/searchresults\.aspx$/i.test(u.pathname) && u.searchParams.get("limit")) {
        const sid = encodeURIComponent(JSON.stringify([u.searchParams.get("limit"), u.searchParams.get("term")]));
        return res(302, "", { location: "/polaris/process.search?cmd=FIND", "set-cookie": `s=${sid}; path=/` });
      }
      if (/process\.search/i.test(u.pathname)) return res(302, "", { location: "/polaris/search/searchresults.aspx" });
      if (/ajaxResults\.aspx$/i.test(u.pathname)) {
        const [limit, term] = JSON.parse(decodeURIComponent((init.headers?.cookie || "").match(/s=([^;]*)/)[1]));
        return res(200, answers(limit, term, +u.searchParams.get("page")));
      }
      return res(404);
    },
  };
}
const EVERYTHING = list(100000, [block(1, "Some book", "k"), block(2, "Another book", "k")]);   // a filter the PAC ignores

test("Salt Lake County: no Blu-ray filter is honoured, so Blu-rays come from a keyword search kept by format icon", async () => {
  const R = await load();
  const lib = R.libFromUrl("https://catalog.slcolibrary.org/polaris/default.aspx?ctx=1.1033.0.0.1");
  const ctx = pac(menu([["TOM=bks", "Book"], ["TOM=dvd", "DVD"], ["TOM=mcd", "Music CD"]]), (limit, term, page) => {
    if (limit === "TOM=dvd") return list(250, [block(10, "Alien [videorecording]", "d", 1979)]);
    if (limit === "TOM=*" && term === "blu-ray")
      return list(200, [block(20, "Dune : part two", "b", 2024), block(21, "Blu-ray players explained", "k"), block(22, "Arrival", "b", 2016), block(23, "Heat", "b", 2017)]);
    return EVERYTHING;   // TOM=brd, TOM=vgm and TOM=* are all "the whole catalog" here
  });
  const plan = await R.plan(lib, ctx);
  assert.deepEqual(plan.map((t) => t.f), ["b", "d"]);
  const b = plan[0];
  assert.deepEqual(b.parts.map((p) => [p.lim, p.term, p.keep]), [["TOM=*", "blu-ray", "b"]]);
  assert.equal(b.pages, 2);
  assert.equal(b.count, 150);   // 200 hits x 3 of 4 rows with the Blu-ray icon
  assert.ok(ctx.calls.some((c) => /limit=TOM=brd/.test(c)), "tried the standard Blu-ray code first");
  assert.ok(ctx.calls.some((c) => /term=blu-ray&by=KW/.test(c)), "keyword search for blu-ray");
  const rows = await R.page(lib, b, 1, ctx);
  assert.deepEqual(rows.map((r) => [r.id, r.f, r.title, r.sub, r.disc]), [["20", "b", "Dune", "part two", 2024], ["22", "b", "Arrival", "", 2016], ["23", "b", "Heat", "", 2017]]);
  const d = await R.page(lib, plan[1], 1, ctx);
  assert.deepEqual(d.map((r) => [r.id, r.f, r.title]), [["10", "d", "Alien"]]);
});

test("Seattle: most discs don't say 'dvd', so the words of the description are searched too, for that library only", async () => {
  const answers = (limit, term) => limit === "TOM=*" && term === "dvd" ? list(200, [block(30, "Twin Peaks", "d", 2010), block(31, "Fargo", "d", 2009)])
    : limit === "TOM=*" && term === "videodisc" ? list(300, [block(30, "Twin Peaks", "d", 2010), block(40, "Tampopo", "d", 2006), block(41, "Ran", "b", 2011), block(42, "A book about videodiscs", "k")])
    : limit === "TOM=*" && term === "videodiscs" ? list(0, []) : EVERYTHING;
  const go = async (url) => { const R = await load(), lib = R.libFromUrl(url), ctx = pac(menu([["TOM=bks", "Book"]]), answers); return { R, lib, ctx, d: (await R.plan(lib, ctx)).find((t) => t.f === "d") }; };
  const { R, lib, ctx, d } = await go("https://spl.polarislibrary.com/polaris/");
  assert.deepEqual(d.parts.map((p) => [p.term, p.pages, p.count > 0]), [["dvd", 2, true], ["videodisc", 3, false]], "the extra list doesn't raise the number of titles expected");
  assert.deepEqual((await R.page(lib, d, 3, ctx)).map((r) => [r.id, r.f]), [["30", "d"], ["40", "d"], ["41", "b"]], "the format icon says what it is, a book is left out");
  assert.deepEqual((await go("https://pac.example.org/polaris/")).d.parts.map((p) => p.term), ["dvd"], "no other catalog is asked more");
});

test("Onondaga: a DVD option labelled 'DVD - All Libraries' is read as DVD", async () => {
  const R = await load();
  const lib = R.libFromUrl("https://catalog.onlib.org/polaris/");
  const ctx = pac(menu([["TOM=brd", "Blu-ray Disc - All Libraries"], ["TOM=dvd", "DVD - All Libraries"], ["TOM=vgm", "Video Game"],
    ["TOM=bdv", "Blu-ray + DVD"], ["TOM=bkv", "Book + DVD"], ["(TOM=mcd OR TOM=msr) AND AB=*", "Music - All Libraries"]]), (limit) => {
    const one = { "TOM=brd": ["b", 30], "TOM=dvd": ["d", 40], "TOM=vgm": ["g", 5], "TOM=bdv": ["b", 7] }[limit];
    return one ? list(one[1], [block(limit.length * 100 + one[1], "Title " + limit, one[0])]) : EVERYTHING;
  });
  const plan = await R.plan(lib, ctx);
  assert.deepEqual(plan.map((t) => [t.f, t.count, t.parts.map((p) => p.lim).join(",")]), [["b", 37, "TOM=brd,TOM=bdv"], ["d", 40, "TOM=dvd"], ["g", 5, "TOM=vgm"]]);
  assert.ok(!ctx.calls.some((c) => /limit=TOM=bkv|AB=/.test(c)), "Book + DVD and music are not searched");
});

test("DVD labels: plain and scoped ones count, combos and audiobooks do not", async () => {
  const R = await load();
  const lib = R.libFromUrl("https://pac.example.org/polaris/");
  const labels = [["TOM=dvd", "DVDs"], ["TOM=dv2", "DVD (all branches)"], ["TOM=bkv", "Book + DVD"], ["TOM=adv", "Audiobook on DVD"], ["TOM=dvx", "DVD and Blu-ray"]];
  const ctx = pac(menu(labels), (limit) => (limit === "TOM=*" ? EVERYTHING : list(3, [block(limit.charCodeAt(5), "X", "d")])));
  const plan = await R.plan(lib, ctx);
  assert.deepEqual(plan.find((t) => t.f === "d").parts.map((p) => p.lim), ["TOM=dvd", "TOM=dv2"]);
});

test("Arlington: '(TOM=dvd) not (TOM=brd)' does not count as listing Blu-ray, so TOM=brd is tried; a 1000-hit list is logged as cut", async () => {
  const R = await load();
  const lib = R.libFromUrl("https://polarisweb.arlingtonlibrary.org/polaris/default.aspx");
  const notes = [];
  const ctx = pac(menu([["(TOM=dvd) not (TOM=brd)", "DVD"], ["TOM=vgm", "Video Game"], ["TOM=bdv", "Blu-ray + DVD"]]), (limit) => {
    if (limit === "(TOM=dvd) not (TOM=brd)") return list(1000, [block(5, "Moonstruck", "d")]);
    if (limit === "TOM=brd") return list(400, [block(6, "Creed II", "b")]);
    if (limit === "TOM=bdv") return list(28, [block(7, "Toy story 5", "b")]);
    if (limit === "TOM=vgm") return list(9, [block(8, "Halo", "g")]);
    return EVERYTHING;
  });
  ctx.log = (...a) => notes.push(a.join(" "));
  const plan = await R.plan(lib, ctx);
  assert.deepEqual(plan.map((t) => [t.f, t.count]), [["b", 428], ["d", 1000], ["g", 9]]);
  assert.deepEqual(plan[0].parts.map((p) => p.lim), ["TOM=bdv", "TOM=brd"]);
  assert.equal(plan[1].parts.length, 1, "a 1000 cap is not re-sorted (every sort reorders the same 1000)");
  assert.ok(notes.some((x) => /stops at 1000 hits/.test(x)));
});

test("a library with real Blu-ray and game filters gets no extra probes or keyword searches", async () => {
  const R = await load();
  const lib = R.libFromUrl("https://pac.example.org/polaris/");
  const ctx = pac(menu([["TOM=brd", "Blu-ray"], ["TOM=dvd", "DVD"], ["TOM=vgm", "Video games"]]), (limit) =>
    limit === "TOM=*" ? EVERYTHING : list(12, [block(limit.charCodeAt(4), "X", "d")]));
  const plan = await R.plan(lib, ctx);
  assert.deepEqual(plan.map((t) => t.f), ["b", "d", "g"]);
  assert.ok(!ctx.calls.some((c) => /term=blu-ray/.test(c)));
  assert.equal(ctx.calls.filter((c) => /searchresults\.aspx/.test(c)).length, 4);   // TOM=* once, then one search per format
});

test("a list cut at the catalog's limit is read year by year, and nothing is missed", async () => {
  const R = await load();
  const lib = R.libFromUrl("https://years.example.org/polaris/");
  const perYear = (y) => (y >= 2000 && y <= 2026 ? 130 : 0);
  const ctx = pac(menu([["TOM=brd", "Blu-ray"], ["TOM=dvd", "DVD"], ["TOM=vgm", "Video games"]]), (limit, term, page) => {
    const m = term.match(/^PD=(\d{4}) AND TOM=dvd$/);
    if (m) { const y = +m[1], n = perYear(y), from = (page - 1) * 100; return n ? list(n, Array.from({ length: Math.max(0, Math.min(100, n - from)) }, (_, i) => block(y * 1000 + from + i, `Film ${y} ${from + i}`, "d", y))) : ""; }
    if (/^PD=/.test(term)) return "";
    if (limit === "TOM=dvd") return list(1000, [block(7, "Old one", "d", 1931)]);
    if (limit === "TOM=brd" || limit === "TOM=vgm") return list(12, [block(limit.charCodeAt(4), "X", limit === "TOM=brd" ? "b" : "g")]);
    return EVERYTHING;
  });
  const d = (await R.plan(lib, ctx)).find((t) => t.f === "d");
  assert.equal(d.count, 27 * 130);
  const ids = new Set(); for (let n = 1; n <= d.pages; n++) for (const r of await R.page(lib, d, n, ctx)) ids.add(r.id);
  assert.equal(ids.size, 27 * 130 + 1, "every year, plus the one older than DVD itself");
});

test("a library that checks for a browser is left alone", async () => {
  const R = await load();
  const lib = R.libFromUrl("https://wall.example.org/polaris/");
  const ctx = pac(menu([["TOM=dvd", "DVD"]]), () => EVERYTHING), real = ctx.fetch;
  ctx.fetch = async (u, i) => /searchresults\.aspx/.test(u) ? (ctx.calls.push(u), { status: 200, ok: true, headers: { get: () => null, getSetCookie: () => [] }, async text() { return "<!-- JavaScript check --> a client that cannot run JavaScript stays here"; } }) : real.call(ctx, u, i);
  await assert.rejects(R.plan(lib, ctx), (e) => /bot wall/.test(e.message) && e.permanent);
  assert.equal(ctx.calls.filter((c) => /searchresults/.test(c)).length, 1, "asked once");
});

test("shelf status: brackets in the label, the library's own copies first, the system's when it owns none", async () => {
  const R = await load();
  const lib = R.libFromUrl("https://avail.example.org/polaris/");
  const z = (local, system) => ["Local", "System"].map((w, i) => `<span class="nsm-brief-label nsm-e31">${w} Availability (physical copies): </span><span class="nsm-short-item nsm-e"><span class="nsm-brief-inline-subzone">${[local, system][i]}</span></span>`).join("</div><div>");
  const row = (cn, title, a) => block(cn, title, "d").replace(/<span class="nsm-brief-label">Available Copies[\s\S]*?<\/span> <span[\s\S]*?<\/span>/, a);
  const ctx = pac(menu([["TOM=dvd", "DVD"]]), (limit) => limit === "TOM=dvd"
    ? list(4, [row(1, "In here", z("2 (of 2)", "9 (of 12)")), row(2, "Out here", z("0 (of 1)", "4 (of 6)")), row(3, "Only elsewhere", z("0 (of 0)", "4 (of 6)")), row(4, "Nowhere in", z("0 (of 0)", "0 (of 6)"))]) : EVERYTHING);
  const d = (await R.plan(lib, ctx)).find((t) => t.f === "d");
  assert.deepEqual((await R.page(lib, d, 1, ctx)).map((r) => r.avail), [1, 0, 1, 0]);
});

test("a library that moved to Vega is noticed on the first request", async () => {
  const R = await load();
  const ctx = pac("", () => ""); ctx.fetch = async (u) => { ctx.calls.push(u); return { status: 200, ok: true, url: u, headers: { get: () => null, getSetCookie: () => [] }, async text() { return "<html><head><title>Vega Discover</title></head></html>"; } }; };
  await assert.rejects(R.plan(R.libFromUrl("https://catalog.forsythpl.org/polaris/"), ctx), /moved to another catalog/);
  assert.equal(ctx.calls.length, 1);
});

test("Baltimore County's own page theme is read, with '(DVD)' taken off the titles", async () => {
  const R = await load();
  const own = (cn, title) => block(cn, title, "d", 2026).replace('<div class="search__position">', `<div class="content-module" id="__pos-${cn}">`);
  const ctx = pac(menu([["TOM=dvd", "DVD"]]), (limit, term) => limit === "TOM=dvd" ? list(150, [own(31, "HEAT (DVD)"), own(32, "Us (2019)")]) : limit === "TOM=*" ? EVERYTHING : list(0, []));
  const lib = R.libFromUrl("https://catalog.bcpl.lib.md.us/polaris/"), plan = await R.plan(lib, ctx);
  const rows = await R.page(lib, plan.find((t) => t.f === "d"), 1, ctx);
  assert.deepEqual(rows.map((r) => [r.id, r.title, r.disc, r.avail]), [["31", "HEAT", 2026, 1], ["32", "Us (2019)", 2026, 1]]);
});

test("a filter from the catalog's own menu that finds nothing is asked again before it's believed (Edison NJ)", async () => {
  const R = await load(); let n = 0;
  const lib = R.libFromUrl("https://slow.example.org/polaris/");
  const ctx = pac(menu([["TOM=dvd", "DVD"], ["TOM=vgm", "Video Game"]]), (limit, term) => {
    if (limit === "TOM=dvd") return n++ ? list(43991, [block(1, "Heat", "d")]) : "";
    if (limit === "TOM=vgm") return list(5, [block(9, "Halo", "g")]);
    if (term === "dvd") return list(7800, [block(1, "Heat", "d")]);
    return EVERYTHING;
  });
  const d = (await R.plan(lib, ctx)).find((t) => t.f === "d");
  assert.deepEqual([d.count, d.parts.map((p) => p.lim).join()], [43991, "TOM=dvd"]);
});

// Cornwall ON, Rivershare and lpl, 12.23.26: ajaxresults sends you back to the search page until the results page was opened in the session
test("a catalog that answers its list only after the results page was opened is read; others don't pay the extra request", async () => {
  for (const picky of [true, false]) {
    const R = await load();
    const lib = R.libFromUrl("https://picky.example.org/polaris/");
    const ctx = pac(menu([["TOM=dvd", "DVD"]]), () => list(1, [block(10, "Alien", "d", 1979)]));
    const real = ctx.fetch.bind(ctx); let opened = 0;
    ctx.fetch = async (url, init = {}) => {
      const u = new URL(url);
      if (/searchresults\.aspx$/i.test(u.pathname) && !u.searchParams.get("limit")) { opened++; ctx.calls.push(url); return { status: 200, ok: true, headers: { get: () => null, getSetCookie: () => ["seen=1; path=/"] }, async text() { return "<html>results page</html>"; } }; }
      if (picky && /ajaxresults\.aspx$/i.test(u.pathname) && !/seen=1/.test(init.headers?.cookie || "")) { ctx.calls.push(url); return { status: 200, ok: true, headers: { get: () => null, getSetCookie: () => [] }, async text() { return "<html>" + "search page ".repeat(3000) + "</html>"; } }; }
      return real(url, init);
    };
    const task = { f: "d", parts: [{ lim: "TOM=dvd", sort: "PD", pages: 1, count: 1 }] };
    const rows = await R.page(lib, task, 1, ctx);
    assert.deepEqual(rows.map((r) => r.title), ["Alien"]);
    assert.equal(opened, picky ? 1 : 0);
  }
});

// Cornwall ON, 12.24.26: "all formats" stops at 10,000, and 9,623 DVDs looked like the whole catalog
test("a working filter with nearly as many hits as a capped 'all formats' is kept; an ignored one is still skipped", async () => {
  for (const works of [true, false]) {
    const R = await load();
    const lib = R.libFromUrl("https://capped.example.org/polaris/");
    const ctx = pac(menu([["TOM=dvd", "DVD"]]), (limit, term) => {
      if (term !== "*") return list(3, [block(5, "A book", "k")]);
      if (limit === "TOM=*") return list(10000, [block(1, "Some book", "k"), block(2, "Another book", "k")]);
      if (limit === "TOM=dvd") return list(9623, works ? [block(10, "Alien", "d", 1979), block(11, "Heat", "d", 1995)] : [block(3, "Third book", "k"), block(4, "Fourth book", "k")]);
      return "";
    });
    const d = (await R.plan(lib, ctx)).find((t) => t.f === "d");
    assert.equal(d?.count ?? 0, works ? 9623 : 0);
  }
});

// Cobleskill NY, 12.27.26: its menu lists no disc formats, and dvd, brd and vgm all answered the same 42,898 books and e-books
test("a code the menu doesn't list that answers other things is skipped, and the word search finds the discs", async () => {
  const R = await load();
  const lib = R.libFromUrl("https://unlisted.example.org/polaris/");
  const books = Array.from({ length: 30 }, (_, i) => block(100 + i, "Book " + i, "k"));
  const ctx = pac(menu([["TOM=pgr", "Video - All Libraries"]]), (limit, term) => {
    if (limit === "TOM=*" && term === "dvd") return list(2, [block(10, "Alien", "d", 1979), block(11, "Heat", "d", 1995)]);
    if (limit === "TOM=*" && term === "*") return list(500000, [block(1, "Some book", "k")]);
    if (/^TOM=(dvd|brd|vgm)$/.test(limit)) return list(42898, books);
    return "";
  });
  const plan = await R.plan(lib, ctx);
  assert.equal(plan.some((t) => t.count > 1000), false);
  assert.equal(plan.find((t) => t.f === "d")?.parts[0].term, "dvd");
});

test("a page that comes back without titles in the middle of a list is a failed page, not a read one (Eastern Shore MD)", async () => {
  const R = await load();
  const lib = R.libFromUrl("https://pac.example.org/polaris/");
  const ctx = pac(menu([["TOM=dvd", "DVD"]]), (l, t, p) => p === 2 || p === 4 ? "<div></div>" : list(400, [block(p, "Film " + p, "d")]));
  const task = { f: "d", parts: [{ lim: "TOM=dvd", sort: "PD", pages: 4, count: 400 }] };
  assert.equal((await R.page(lib, task, 1, ctx)).length, 1);
  await assert.rejects(R.page(lib, task, 2, ctx), /page 2 of 4 came back without titles/);
  assert.equal((await R.page(lib, task, 3, ctx)).length, 1);
  assert.deepEqual(await R.page(lib, task, 4, ctx), [], "the last page may be empty: the list got shorter meanwhile");
});
