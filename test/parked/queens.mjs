// Queens reader against canned search answers. The cards below are copied byte for byte from www.queenslibrary.org
// search fragments (12.2.26), escaping included. No live catalog is contacted.
//   node --test test/queens.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { libFromUrl, plan, page, recordTemplate, libraryName, cards, parseTitle } from "../readers/queens.mjs";

const RAW = [
  ["883395", "{&quot;id&quot;:&quot;883395&quot;,&quot;message&quot;:null,&quot;timestamp&quot;:1796229576,&quot;title&quot;:&quot;\\\\\\&quot;Fort Apache\\\\\\&quot; [Blu-ray] &quot;,&quot;author&quot;:&quot;By Bellah, James Warner, 1899-1976.&quot;,&quot;callNumber&quot;:&quot;Blu-ray&quot;,&quot;alternateAuthorVirtua&quot;:&quot;Bellah, James Warner, 1899-1976.&quot;,&quot;catalogDate&quot;:null,&quot;modifiedDate&quot;:&quot;2025-04-12&quot;,&quot;formatType&quot;:&quot;Blu-ray&quot;,&quot;language&quot;:&quot;English&quot;,&quot;leader7&quot;:&quot;m&quot;,&quot;publicationData&quot;:{&quot;date&quot;:&quot;2012&quot;,&quot;publication&quot;:&quot; by Turner Entertainment Co. ; [Atlanta, Ga.]  by Warner Home Video : Burbank, Calif.  by RKO Pictures,&quot;},&quot;requestLevel&quot;:&quot;Bib&quot;,&quot;alsoAvailable&quot;:null,&quot;requestAble&quot;:true,&quot;defaultItemType&quot;:null,&quot;callUrl&quot;:&quot;\\/blu-ray\\/%22Fort-Apache%22-[Blu-ray]\\/883395&quot;,&quot;generalDataSummary&quot;:&quot;The soldiers at Fort Apache may disagree with the tactics of their glory-seeking new commander. But to a man, they&#039;...&quot;,&quot;widgetParam2&quot;:1,&quot;chamoDefaultImage&quot;:&quot;\\/sites\\/default\\/files\\/img-category\\/Bluray_208x178.png&quot;,&quot;chamoDefaultImageQV&quot;:&quot;\\/sites\\/default\\/files\\/img-node-level\\/Bluray_259x396.png&quot;,&quot;ebsco_code&quot;:&quot;883929222087&quot;,&quot;ebsco_type&quot;:&quot;upc&quot;,&quot;author_search_link&quot;:&quot;Bellah, James Warner, 1899-1976.&quot;}"],
  ["853686", "{&quot;id&quot;:&quot;853686&quot;,&quot;message&quot;:null,&quot;timestamp&quot;:1796229576,&quot;title&quot;:&quot; \\u6211\\u8b80\\u7d93\\u5178\\u5165\\u9580\\u7bc7 \\\\\\&quot;\\u8ad6\\u8a9e\\\\\\&quot;: \\u541b\\u5b50\\u8207\\u5c0f\\u4eba, \\\\\\&quot;\\u8ad6\\u8a9e\\\\\\&quot; \\u7684\\u9b45\\u529b. \\/ Wo du jing dian ru men pian [DVD] : \\\\\\&quot;Lun yu\\\\\\&quot;: jun zi yu xiao...&quot;,&quot;author&quot;:&quot;By \\u5b5f\\u5baa\\u5b9e \\/   Meng Xianshi.&quot;,&quot;callNumber&quot;:&quot;CHI DVD&quot;,&quot;alternateAuthorVirtua&quot;:&quot;Meng Xianshi.&quot;,&quot;catalogDate&quot;:null,&quot;modifiedDate&quot;:&quot;2024-05-12&quot;,&quot;formatType&quot;:&quot;Blu-ray&quot;,&quot;language&quot;:&quot;Chinese&quot;,&quot;leader7&quot;:&quot;m&quot;,&quot;publicationData&quot;:{&quot;publication&quot;:&quot;[200-?] by Sha ou guo ji duo mei ti gu fen you xian gong si, Taibei &quot;},&quot;requestLevel&quot;:&quot;Bib&quot;,&quot;alsoAvailable&quot;:null,&quot;requestAble&quot;:true,&quot;defaultItemType&quot;:null,&quot;callUrl&quot;:&quot;\\/blu-ray\\/\\u6211\\u8b80\\u7d93\\u5178\\u5165\\u9580\\u7bc7-%22\\u8ad6\\u8a9e%22:-\\u541b\\u5b50\\u8207\\u5c0f\\u4eba,-%22\\u8ad6\\u8a9e%22-\\u7684\\u9b45\\u529b.---Wo-du-jing-dian-ru-men-pian-[DV\\/853686&quot;,&quot;widgetParam2&quot;:1,&quot;chamoDefaultImage&quot;:&quot;\\/sites\\/default\\/files\\/img-category\\/Bluray_208x178.png&quot;,&quot;chamoDefaultImageQV&quot;:&quot;\\/sites\\/default\\/files\\/img-node-level\\/Bluray_259x396.png&quot;,&quot;author_search_link&quot;:&quot;Meng Xianshi.&quot;}"],
  ["539509", "{&quot;id&quot;:&quot;539509&quot;,&quot;message&quot;:null,&quot;timestamp&quot;:1796229576,&quot;title&quot;:&quot;Letters from Iwo Jima [Blu-ray] &quot;,&quot;author&quot;:&quot;By Eastwood, Clint, 1930-&quot;,&quot;callNumber&quot;:&quot;JPN Blu-ray&quot;,&quot;alternateAuthorVirtua&quot;:&quot;Eastwood, Clint, 1930-&quot;,&quot;catalogDate&quot;:null,&quot;modifiedDate&quot;:&quot;2025-05-06&quot;,&quot;formatType&quot;:&quot;Blu-ray&quot;,&quot;language&quot;:&quot;Japanese&quot;,&quot;leader7&quot;:&quot;m&quot;,&quot;publicationData&quot;:{&quot;publication&quot;:&quot;[2007] by Warner Home Video, Burbank, CA &quot;},&quot;requestLevel&quot;:&quot;Bib&quot;,&quot;alsoAvailable&quot;:null,&quot;requestAble&quot;:true,&quot;defaultItemType&quot;:null,&quot;callUrl&quot;:&quot;\\/blu-ray\\/Letters-from-Iwo-Jima-[Blu-ray]\\/539509&quot;,&quot;generalDataSummary&quot;:&quot;Sixty-one years ago, the United States and Japanese armies met on Iwo Jima. Decades later, hundreds of letters are ...&quot;,&quot;widgetParam2&quot;:1,&quot;chamoDefaultImage&quot;:&quot;\\/sites\\/default\\/files\\/img-category\\/Bluray_208x178.png&quot;,&quot;chamoDefaultImageQV&quot;:&quot;\\/sites\\/default\\/files\\/img-node-level\\/Bluray_259x396.png&quot;,&quot;ebsco_code&quot;:&quot;9781419844980&quot;,&quot;ebsco_type&quot;:&quot;isbn&quot;,&quot;author_search_link&quot;:&quot;Eastwood, Clint, 1930-&quot;}"],
  ["1176523", "{&quot;id&quot;:&quot;1176523&quot;,&quot;message&quot;:null,&quot;timestamp&quot;:1796229550,&quot;title&quot;:&quot;Star wars Jedi [video game Xbox One] : Fallen order &quot;,&quot;author&quot;:&quot;By Electronic Arts (Firm), publisher.&quot;,&quot;callNumber&quot;:&quot;VIDEO GAME&quot;,&quot;alternateAuthorVirtua&quot;:&quot;Electronic Arts (Firm),&quot;,&quot;catalogDate&quot;:null,&quot;modifiedDate&quot;:&quot;2024-12-25&quot;,&quot;formatType&quot;:&quot;Video Game&quot;,&quot;language&quot;:&quot;English&quot;,&quot;leader7&quot;:&quot;m&quot;,&quot;publicationData&quot;:{&quot;date&quot;:&quot;2019&quot;,&quot;publication&quot;:&quot;[2019] by Electronic Arts Inc., Redwood City, CA &quot;},&quot;requestLevel&quot;:&quot;Bib&quot;,&quot;alsoAvailable&quot;:null,&quot;requestAble&quot;:true,&quot;defaultItemType&quot;:null,&quot;callUrl&quot;:&quot;\\/video-game\\/Star-wars-Jedi-[video-game-Xbox-One]-:-Fallen-order\\/1176523&quot;,&quot;generalDataSummary&quot;:&quot;A galaxy-spanning adventure awaits in Star Wars Jedi: Fallen Order, a new 3rd person action-adventure title from Re...&quot;,&quot;widgetParam2&quot;:1,&quot;chamoDefaultImage&quot;:&quot;\\/sites\\/default\\/files\\/img-category\\/VideoGames_208x178.png&quot;,&quot;chamoDefaultImageQV&quot;:&quot;\\/sites\\/default\\/files\\/img-node-level\\/VideoGames_259x396.png&quot;,&quot;ebsco_code&quot;:&quot;014633738353&quot;,&quot;ebsco_type&quot;:&quot;upc&quot;,&quot;author_search_link&quot;:&quot;Electronic Arts (Firm),&quot;}"],
  ["466819", "{&quot;id&quot;:&quot;466819&quot;,&quot;message&quot;:null,&quot;timestamp&quot;:1796229550,&quot;title&quot;:&quot;Fallout 2 : a post nuclear role playing game.&quot;,&quot;author&quot;:&quot;By Interplay Productions.&quot;,&quot;callNumber&quot;:&quot;794.8 F&quot;,&quot;alternateAuthorVirtua&quot;:&quot;Interplay Productions.&quot;,&quot;catalogDate&quot;:null,&quot;modifiedDate&quot;:&quot;2024-05-12&quot;,&quot;formatType&quot;:&quot;eResource&quot;,&quot;language&quot;:&quot;English&quot;,&quot;leader7&quot;:&quot;m&quot;,&quot;publicationData&quot;:{&quot;date&quot;:&quot;1998&quot;,&quot;publication&quot;:&quot; by Interplay, Irvine, CA &quot;},&quot;requestLevel&quot;:&quot;Bib&quot;,&quot;alsoAvailable&quot;:null,&quot;requestAble&quot;:true,&quot;defaultItemType&quot;:null,&quot;callUrl&quot;:&quot;\\/eresource\\/Fallout-2-:-a-post-nuclear-role-playing-game\\/466819&quot;,&quot;generalDataSummary&quot;:&quot;It&#039;s been 80 long years since your ancestor trod across the wastelands. As you search for the Garden of Eden Creati...&quot;,&quot;widgetParam2&quot;:1,&quot;chamoDefaultImage&quot;:&quot;\\/sites\\/default\\/files\\/img-category\\/eResource_208x178.png&quot;,&quot;chamoDefaultImageQV&quot;:&quot;\\/sites\\/default\\/files\\/img-node-level\\/eResource_259x396.png&quot;,&quot;author_search_link&quot;:&quot;Interplay Productions.&quot;}"],
  ["176965", "{&quot;id&quot;:&quot;176965&quot;,&quot;message&quot;:null,&quot;timestamp&quot;:1796229892,&quot;title&quot;:&quot;LITERATURA ROMANA&quot;,&quot;author&quot;:&quot;&quot;,&quot;callNumber&quot;:&quot;RM 859.09 L&quot;,&quot;alternateAuthorVirtua&quot;:&quot;&quot;,&quot;catalogDate&quot;:null,&quot;modifiedDate&quot;:&quot;2024-05-12&quot;,&quot;formatType&quot;:&quot;Collection Item&quot;,&quot;language&quot;:&quot;English&quot;,&quot;leader7&quot;:&quot;m&quot;,&quot;publicationData&quot;:[],&quot;requestLevel&quot;:&quot;Bib&quot;,&quot;alsoAvailable&quot;:null,&quot;requestAble&quot;:true,&quot;defaultItemType&quot;:null,&quot;authorArraySearchable&quot;:[],&quot;callUrl&quot;:&quot;\\/collection-item\\/LITERATURA-ROMANA\\/176965&quot;,&quot;widgetParam2&quot;:1,&quot;chamoDefaultImage&quot;:&quot;\\/sites\\/default\\/files\\/img-category\\/everything_208x178.png&quot;,&quot;chamoDefaultImageQV&quot;:&quot;\\/sites\\/default\\/files\\/img-node-level\\/everything_259x396.png&quot;}"],
  ["764767", "{&quot;id&quot;:&quot;764767&quot;,&quot;message&quot;:null,&quot;timestamp&quot;:1796229890,&quot;title&quot;:&quot;Heat guy J. The complete series [DVD] &quot;,&quot;author&quot;:&quot;By Akane, Kazuki, 1962-&quot;,&quot;callNumber&quot;:&quot;DVD&quot;,&quot;alternateAuthorVirtua&quot;:&quot;Akane, Kazuki, 1962-&quot;,&quot;catalogDate&quot;:null,&quot;modifiedDate&quot;:&quot;2024-05-12&quot;,&quot;formatType&quot;:&quot;DVD&quot;,&quot;language&quot;:&quot;English&quot;,&quot;leader7&quot;:&quot;m&quot;,&quot;publicationData&quot;:{&quot;date&quot;:&quot;2002&quot;,&quot;publication&quot;:&quot;2003 by FUNimation Productions, Flower Mound, Tex. &quot;},&quot;requestLevel&quot;:&quot;Bib&quot;,&quot;alsoAvailable&quot;:null,&quot;requestAble&quot;:true,&quot;defaultItemType&quot;:null,&quot;callUrl&quot;:&quot;\\/dvd\\/Heat-guy-J.-The-complete-series-[DVD]\\/764767&quot;,&quot;generalDataSummary&quot;:&quot;A special agent, Daisuke Aurora, works for Special Services Division of the Bureau of Urban Safety in Metropolis of...&quot;,&quot;widgetParam2&quot;:1,&quot;chamoDefaultImage&quot;:&quot;\\/sites\\/default\\/files\\/img-category\\/DVD_208x178.png&quot;,&quot;chamoDefaultImageQV&quot;:&quot;\\/sites\\/default\\/files\\/img-node-level\\/DVD_259x396.png&quot;,&quot;ebsco_code&quot;:&quot;1421018837&quot;,&quot;ebsco_type&quot;:&quot;isbn&quot;,&quot;author_search_link&quot;:&quot;Akane, Kazuki, 1962-&quot;}"],
];
const raw = (id) => RAW.find(r => r[0] === id)[1];
const card = (id) => `<div class="search-results card"><script>arrJsonData_chamo['${id}'] = '${raw(id)}';</script></div>`;
const fragment = (p, ids) => `<div class="test">\n<script>// var arrJsonData_chamo = {};</script>${ids.map(card).join("\n")}<input type="hidden" class="prTotalNum${p}" value="${ids.length}" />`;
const SEARCH_PAGE = (fmt, n) => `<!DOCTYPE html><html><div id="search-results-wrapper"></div><script>prTotal = '12';
facetsInfo = '{\\"AUTHOR_facet\\":{\\"Warner Home Video (Firm)\\":2617},\\"FORMAT_facet\\":{\\"${fmt}\\":${n}},\\"SUBJECT_facet\\":{}}';
facetsTotal = '${n}';</script></html>`;
const COUNTS = { BLURAY: 13, DVD: 25, MOVIE: 0, VIDEO_GAME: 2 };

function ctxFor() {
  const calls = [];
  return {
    calls, log() {},
    async fetch(url) {
      const u = new URL(url); calls.push(u);
      const fmt = u.searchParams.get("searchFilter").replace(/^ FORMAT_facet:/, "");
      let body;
      // a format with no records: the page shows the whole catalog's total and no such format
      if (u.pathname === "/search/book") body = COUNTS[fmt] ? SEARCH_PAGE(fmt, COUNTS[fmt]) : SEARCH_PAGE("BOOK", 1342120);
      else {
        assert.equal(u.pathname, "/search/call");
        const p = +u.searchParams.get("pageParam");
        const ids = fmt === "BLURAY" ? ["883395", "853686", "539509"] : fmt === "VIDEO_GAME" ? ["1176523", "466819"] : ["764767", "176965"];
        body = p === 0 ? `<!DOCTYPE html><html><div id="search-results-wrapper">${ids.map(card).join("")}</div></html>` : fragment(p, ids);
      }
      return { ok: true, status: 200, headers: new Headers({ "content-type": "text/html; charset=UTF-8" }), async text() { return body; } };
    },
  };
}

test("links: only QPL's own host, record link opens any format", async () => {
  for (const u of ["https://www.queenslibrary.org/search/book?searchField=dvd", "queenslibrary.org", "https://WWW.QueensLibrary.org/dvd/Kler-[DVD]/1056804"])
    assert.equal(libFromUrl(u)?.id, "queens.queenslibrary.org", u);
  for (const u of ["https://discover.bklynlibrary.org/", "https://queenslibrary.org.example.com/", "https://digitalarchives.queenslibrary.org/", "%%%"])
    assert.equal(libFromUrl(u), null, u);
  assert.equal(recordTemplate(libFromUrl("queenslibrary.org")), "https://www.queenslibrary.org/dvd/record/{id}");
  assert.equal(await libraryName(), "Queens Public Library");
});

test("plan: one count per format from the search page, 12 cards a page, an empty format skipped", async () => {
  const ctx = ctxFor();
  const tasks = await plan(libFromUrl("queenslibrary.org"), ctx);
  assert.deepEqual(tasks.map(t => [t.key, t.f, t.fmt, t.pages, t.count]), [["b", "b", "BLURAY", 2, 13], ["d", "d", "DVD", 3, 25], ["g", "g", "VIDEO_GAME", 1, 2]]);
  assert.equal(ctx.calls.length, 4);
});

test("cards: the escaped JSON decodes (quotes, \\u escapes, &#039;)", () => {
  const c = cards(fragment(1, ["883395", "853686"]));
  assert.equal(c[0].title, '"Fort Apache" [Blu-ray] ');
  assert.equal(c[0].ebsco_type, "upc");
  assert.match(c[0].generalDataSummary, /they'/);
  assert.match(c[1].title, /^ 我讀經典入門篇 "論語"/);
});

test("page: pageParam = page - 1, title sort, rows with format from the title tag", async () => {
  const ctx = ctxFor(), lib = libFromUrl("queenslibrary.org");
  const rows = await page(lib, { key: "b", f: "b", fmt: "BLURAY", pages: 2 }, 2, ctx);
  const u = ctx.calls.at(-1);
  assert.equal(u.searchParams.get("pageParam"), "1");
  assert.equal(u.searchParams.get("solrsort"), "TITLE_min_ssort ASC");
  assert.equal(u.searchParams.get("searchField"), "*");
  assert.deepEqual(rows.map(r => [r.id, r.f, r.title, r.disc, r.avail, r.holds, r.subj]), [
    ["883395", "b", '"Fort Apache"', 2012, 0, 0, ""],
    ["853686", "d", '我讀經典入門篇 "論語": 君子與小人, "論語" 的魅力', 0, 0, 0, "foreign films"],   // filed under Blu-ray, tagged [DVD]
    ["539509", "b", "Letters from Iwo Jima", 2007, 0, 0, "foreign films"],
  ]);
  assert.equal(rows[0].cover, "");   // a UPC: no cover
  assert.equal(rows[2].cover, "https://images-na.ssl-images-amazon.com/images/P/1419844989.01.MZZZZZZZ.jpg");
  const first = await page(lib, { key: "b", f: "b", fmt: "BLURAY", pages: 2 }, 1, ctx);   // pageParam 0 answers a whole page
  assert.equal(ctx.calls.at(-1).searchParams.get("pageParam"), "0");
  assert.equal(first.length, 3);
});

test("games: platform from the tag, CD-ROM software and non-disc collection items skipped", async () => {
  const ctx = ctxFor(), lib = libFromUrl("queenslibrary.org");
  const g = await page(lib, { key: "g", f: "g", fmt: "VIDEO_GAME", pages: 1 }, 1, ctx);
  assert.deepEqual(g.map(r => [r.id, r.f, r.title, r.sub, r.plat]), [["1176523", "g", "Star wars Jedi", "Fallen order", "Xbox One"]]);
  const d = await page(lib, { key: "dm", f: "d", fmt: "MOVIE", pages: 1 }, 1, ctx);
  assert.deepEqual(d.map(r => [r.id, r.title, r.sub, r.disc]), [["764767", "Heat guy J", "The complete series", 2002]]);
});

test("a page that is not the catalog's answer is an error, not an empty page", async () => {
  const ctx = { log() {}, async fetch() { return { ok: true, status: 200, headers: new Headers(), async text() { return "<html><body>Request Rejected</body></html>"; } }; } };
  await assert.rejects(page(libFromUrl("queenslibrary.org"), { f: "d", fmt: "DVD", pages: 9 }, 3, ctx), /without its result list/);
});

test("titles", () => {
  assert.deepEqual(parseTitle("Coup de torchon [DVD] = Clean slate", "d"), { f: "d", title: "Coup de torchon", sub: "Clean slate", plat: "" });
  assert.deepEqual(parseTitle(" 蓝蝶之谜 / Lan die zhi mi [DVD] ", "d"), { f: "d", title: "蓝蝶之谜", sub: "Lan die zhi mi", plat: "" });
  assert.deepEqual(parseTitle("Ōkamiden [video game DS].", "g"), { f: "g", title: "Ōkamiden", sub: "", plat: "DS" });
  assert.deepEqual(parseTitle("Dune [4K Ultra HD + Blu-ray] : part two", "d"), { f: "b", title: "Dune", sub: "part two", plat: "" });
  assert.equal(parseTitle(" 一江春水向东流 / Yi jiang chun shui xiang dong liu [VCD] ", "d"), null);
});
