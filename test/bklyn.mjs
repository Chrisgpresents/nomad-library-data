// Brooklyn reader against canned Solr select answers (shapes recorded from discover.bklynlibrary.org 12.2.26).
// No live catalog is contacted.
//   node --test test/bklyn.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { libFromUrl, plan, page, recordTemplate, libraryName, splitTitle, isBluRay } from "../readers/bklyn.mjs";

const doc = (id, ts_title, ts_primary_title, extra = {}) => ({ id, ts_title, ts_primary_title, ts_language: "English", is_publish_year: 2019,
  tm_isbn: ["031398175568"], tm_subjects: ["Drama", "Feature films"], bs_available: true, is_holds: 0, ...extra });
const DVDS = [
  doc("11238638", "Diary of a mad black woman", "Diary of a mad black woman", { bs_available: false, is_holds: 3, is_publish_year: 2005 }),
  doc("11983729", "Rescue me. The complete second season.", "Rescue me.", { tm_isbn: ["9780780021991"] }),
  doc("12056598", "Aloha Scooby-Doo! / Hanna-Barbera and Warner Bros. present ; produced & directed by Tim Maltby", "Aloha Scooby-Doo!"),
  doc("12100001", "Rebecca  vol/disc 4 (DVD)", "Rebecca  vol/disc 4 (DVD)", { ts_language: "French" }),
];
const CANDIDATES = [
  doc("12056598", "Heathers", "Heathers", { zm_bib_varfields: ["655 || {{a}} Blu-ray discs.", "538 || {{a}} DVD ; NTSC ; widescreen.", "300 || {{a}} 1 videodisc (106 min.)"] }),
  doc("12999999", "Dune. Part two", "Dune.", { zm_bib_varfields: ["300 || {{a}} 1 videodisc (166 min.) : || {{b}} Blu-ray, sound, color", "520 || {{a}} now on Blu-ray"] }),
];

function ctxFor() {
  const calls = [];
  return {
    calls, log() {},
    async fetch(url) {
      const u = new URL(url); calls.push(u);
      assert.equal(u.origin + u.pathname, "https://discover.bklynlibrary.org/api/select/v2.php");
      const fqs = u.searchParams.getAll("fq");
      assert.ok(fqs.includes("ss_type:catalog") && fqs.includes("bs_suppressed:false"));
      let list = [];
      if (fqs.includes('ts_material_type:"DVD"')) list = u.searchParams.get("q") ? CANDIDATES : DVDS;
      const rows = +u.searchParams.get("rows"), start = +(u.searchParams.get("start") || 0);
      const body = { response: { numFound: list.length, start, numFoundExact: true, docs: list.slice(start, start + rows) } };
      return { ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), async json() { return body; } };
    },
  };
}

test("links: only BPL's own hosts, one fixed id, record link", async () => {
  for (const u of ["https://discover.bklynlibrary.org/?catalog=true&search=alien", "discover.bklynlibrary.org", "https://www.bklynlibrary.org/", "https://DISCOVER.bklynlibrary.org/item?b=11238638"])
    assert.equal(libFromUrl(u)?.id, "bklyn.discover.bklynlibrary.org", u);
  for (const u of ["https://www.queenslibrary.org/", "https://bklynlibrary.org.evil.com/", "https://nypl.bibliocommons.com/", "not a url at all"])
    assert.equal(libFromUrl(u), null, u);
  assert.equal(recordTemplate(libFromUrl("discover.bklynlibrary.org")), "https://discover.bklynlibrary.org/item?b={id}");
  assert.equal(await libraryName(), "Brooklyn Public Library");
});

test("plan: Blu-ray candidates first (count 0), DVDs by count, no game task when BPL has none", async () => {
  const ctx = ctxFor();
  const tasks = await plan(libFromUrl("discover.bklynlibrary.org"), ctx);
  assert.deepEqual(tasks.map(t => [t.key, t.f, t.pages, t.count]), [["b", "b", 1, 0], ["d", "d", 1, 4]]);
  assert.ok(ctx.calls.every(u => u.searchParams.get("rows") === "0"));
});

test("page: rows, stable id order, 10,000 a request, availability and holds from the list", async () => {
  const ctx = ctxFor(), lib = libFromUrl("discover.bklynlibrary.org");
  const rows = await page(lib, { key: "d", f: "d", pages: 1 }, 1, ctx);
  const u = ctx.calls.at(-1);
  assert.equal(u.searchParams.get("rows"), "10000");
  assert.equal(u.searchParams.get("start"), "0");
  assert.equal(u.searchParams.get("sort"), "id asc");
  assert.deepEqual(rows.map(r => [r.id, r.title, r.sub, r.f, r.disc, r.avail, r.holds]), [
    ["11238638", "Diary of a mad black woman", "", "d", 2005, 0, 3],
    ["11983729", "Rescue me", "The complete second season", "d", 2019, 1, 0],
    ["12056598", "Aloha Scooby-Doo!", "", "d", 2019, 1, 0],
    ["12100001", "Rebecca", "Disc 4", "d", 2019, 1, 0],
  ]);
  assert.equal(rows[0].cover, "");   // a UPC is not an ISBN
  assert.equal(rows[1].cover, "https://images-na.ssl-images-amazon.com/images/P/0780021991.01.MZZZZZZZ.jpg");
  assert.equal(rows[0].subj, "Drama | Feature films");
  assert.match(rows[3].subj, /^foreign films \| /);
  await page(lib, { key: "d", f: "d", pages: 3 }, 3, ctx);
  assert.equal(ctx.calls.at(-1).searchParams.get("start"), "20000");
});

test("Blu-ray: only a physical description or title says so, the copied genre heading does not", async () => {
  const ctx = ctxFor(), lib = libFromUrl("discover.bklynlibrary.org");
  const rows = await page(lib, { key: "b", f: "b", pages: 1 }, 1, ctx);
  assert.deepEqual(rows.map(r => [r.id, r.f, r.title, r.sub]), [["12999999", "b", "Dune", "Part two"]]);
  assert.match(ctx.calls.at(-1).searchParams.get("fl"), /zm_bib_varfields/);
  assert.equal(isBluRay(["520 || {{a}} Now on Blu-ray!"]), false);
  assert.equal(isBluRay(["538 || {{a}} Blu-ray, region A; 4K Ultra HD."]), true);
});

test("titles", () => {
  assert.deepEqual(splitTitle("Eid milad Laila = Laila's birthday", "Eid milad Laila ="), { title: "Eid milad Laila", sub: "Laila's birthday" });
  assert.deepEqual(splitTitle("Casanova (DVD)", "Casanova (DVD)"), { title: "Casanova", sub: "" });
  assert.deepEqual(splitTitle("I [heart] Huckabees", "I [heart] Huckabees"), { title: "I Huckabees", sub: "" });
});
