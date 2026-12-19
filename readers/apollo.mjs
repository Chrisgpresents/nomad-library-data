// Apollo by Biblionix reader (https://<library>.biblionix.com/catalog/), small US public libraries.
// The catalog page is a JavaScript app; it searches in two calls, and so does this reader:
//   GET  /catalog/ajax_backend/search_setup.xml.pl?search=<command>   -> <root search_id="N"/>
//   POST /catalog/ajax_backend/perform_search.xml.pl {"search_id":N,"catalog_version":..,"max_results":100000}
//        -> XML, one <s> per title and shelf location with title, medium, call number, year and every copy's
//           in/out state. The whole result comes in one answer: there is no offset or page parameter.
// Commands: "medium:<id>", "mattype:<id>", "call:<prefix>" (call number starts with, any case), "after:<date>",
// joined with " & " and " | " (more than two OR terms need nesting: "(a | (b | c))"), at most ~250 characters.
// Cost: the server spends ~7 ms per matching title (Killeen 2,506 DVDs = 19 s, Victoria 13,434 = 103 s, whatever
// max_results says), and the copier stops a request at 60 s. So a big medium is cut into call-number prefixes:
// plan() reads a sample (titles added in the last 2 years) to learn the call numbers ("AV-DVD ACTION ...") and the
// sizes, then gives each page one command that should match <= ~2,500 titles. Every other first character at each
// level gets a (cheap, mostly empty) command too, so no call number is skipped.
// Formats: the library's own "medium" names from the advanced search menu ("Video (DVD)", "Blu-ray videorecording",
// "PS5 video games", "DVD TV - Drama"...); Blu-rays filed under a DVD medium are found by call number/title.
export const system = "apollo";
const MAXCMD = 240;        // the server cuts a command at ~255 characters (measured: the 14th "biblio:" term was cut)
const TARGET = 2500;       // titles per request we aim for (~19 s at 7.5 ms a title)
const HARD = 6000;         // above this one request would pass the copier's 60 s timeout: never ask for it
const SMALL = 3000;        // keyword "dvd" + "blu-ray" at or under this: the whole video collection fits a few requests
const WINDOW_DAYS = 730;   // sample: titles added in the last 2 years
const ALPHA = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", " ", "-", ".", "/"];
const SAFE = /^[A-Z0-9 .\/'#+!?$%*,;=@~\-À-ÿ]$/;   // a character that can stand in a call: prefix ( ) | & : " _ cannot

export function libFromUrl(url) {
  let u;
  const s = String(url || "").trim();
  try { u = new URL(s); } catch { try { u = new URL("https://" + s); } catch { return null; } }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase();
  const m = host.match(/^([a-z0-9][a-z0-9-]*)\.biblionix\.com$/);
  if (!m || m[1] === "www" || /-images$/.test(m[1])) return null;
  return { id: "apollo." + host, host, base: "https://" + host };
}
export function recordTemplate(lib) { return lib.base + "/catalog/?search_biblio={id}"; }

const ent = (s) => String(s || "").replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/­/g, "");
const attrs = (tag) => { const o = {}; for (const m of tag.matchAll(/([\w-]+)="([^"]*)"/g)) if (!(m[1] in o)) o[m[1]] = m[2]; return o; };
const permanent = (msg) => Object.assign(new Error(msg), { permanent: true });

async function text(res) { return await res.text(); }
export async function libraryName(lib, ctx) {
  const x = await text(await ctx.fetch(lib.base + "/catalog/ajax_backend/library_info.xml.pl"));
  const m = x.match(/<root\b[^>]*\bname="([^"]*)"/);
  return m ? ent(m[1]).trim() : "";
}

// ---- one search: setup + perform. Returns the XML text (checked complete).
async function search(lib, ctx, cmd, extra = {}) {
  const x = await text(await ctx.fetch(`${lib.base}/catalog/ajax_backend/search_setup.xml.pl?search=${encodeURIComponent(cmd)}`));
  const id = (x.match(/search_id="(\d+)"/) || [])[1];
  if (!id) throw new Error("apollo: search_setup gave no search id");
  const res = await ctx.fetch(`${lib.base}/catalog/ajax_backend/perform_search.xml.pl`, {
    method: "POST", headers: { "content-type": "application/json", accept: "text/xml" },
    body: JSON.stringify({ search_id: +id, catalog_version: "2026-01-16.01", max_results: 100000, ...extra }),
  });
  const s = await text(res);
  if (!/^\s*<root[\s>]/.test(s) || !/<\/root>\s*$/.test(s)) throw new Error("apollo: search answer cut short or not XML");
  return s;
}
// titles matching a keyword (fast index path: ids only, all of them). Used only to size the collection.
async function keywordCount(lib, ctx, word) {
  const s = await search(lib, ctx, "keyword:" + word, { biblios_only: true, max_results: undefined });
  return (s.match(/<biblio\b/g) || []).length;
}
function parseRows(s) {
  const out = [];
  for (const m of s.matchAll(/<s\s([^>]*)>([\s\S]*?)<\/s>/g)) {
    const a = attrs(m[1]), inner = m[2];
    const own = (inner.match(/<ol id="0"[\s\S]*?<\/ol>/) || [""])[0];
    a.copies = own ? +((own.match(/^<ol id="0"[^>]*\bt="(\d+)"/) || [])[1] || 0) : -1;   // -1: not stated
    a.in = [...own.matchAll(/<br\b[^>]*\bin="(\d+)"/g)].some(x => +x[1] > 0) || /<h\b[^>]*available="1"/.test(own) ? 1 : 0;
    out.push(a);
  }
  return out;
}

// ---- formats from names
const GAME = /video ?games?|\bvg\b|nintendo|\bswitch\b|playstation|\bps ?[2-5]\b|\bxbox|\bwii\b|\b3ds\b|\bgamecube\b/i;
const BLU = /blu-?ray|\bbluray\b|\bblu\b|\b4k\b|\buhd\b/i;
// in a call number "BLU" is also a cutter ("JVID BLU" = Blue chicken): only at the start ("BLU BAT", "JBLU LEG")
const CALL_BLU = /^\s*(?:J|Y|YA|JUV|AV-?)?\s*BLU(?:\b|-?RAY)|BLU-?RAY|\bBLURAY|\b4K\b|\bUHD\b/i;
const VIDEO = /\bdvds?\b|videodisc|videorecording|\bvideos?\b|\bmovies?\b|\bfilms?\b|\btv\b|\bdvd/i;
const SKIP = /audio|music|sound|\bcds?\b|compact disc|book|\bvhs\b|cassette|playaway|launch ?pad|libby|hoopla|kanopy|cloud ?library|biblioboard|creativebug|librivox|gutenberg|e-?video|stream|download|online|electronic|equipment|\bkits?\b|player|magazine|newspaper|microform|\bmaps?\b|realia|\btoys?\b|\btools?\b|yoto|wonderbook|\blot\b|things|print|whazoodle|hotspot|laptop|chrome|tablet|e-?reader|board game|puzzle|periodical|console/i;
// never discs we want, even with "DVD" or "game" in the name ("DVD-Audio book", "Video Game Controller", "Board Game")
const NOT_DISC = /audio|book|controller|console|accessor|headset|equipment|player|\bvhs\b|cassette|stream|download|online|kanopy|hoopla|e-?video|board|card game|puzzle|domino|table ?top|\bkits?\b/i;
function mediumKind(name) {
  const n = String(name || "");
  if (NOT_DISC.test(n)) return null;
  if (GAME.test(n)) return { f: "g", sure: true };
  if (SKIP.test(n) && !/\bdvd|blu-?ray/i.test(n)) return null;
  if (BLU.test(n)) return { f: "b", sure: true };
  if (VIDEO.test(n)) return { f: "d", sure: true };
  if (/\bgames?\b/i.test(n)) return { f: "g", sure: false };                       // board games share it: rows decide
  if (/multi-?media|\ba\/?v\b|combo/i.test(n)) return { f: "d", sure: false };     // rows decide
  return null;
}
// a material type name that says Blu-ray and not "DVD/Blu-ray" (Kyle "Adult DVD, BLU-RAY, & 4K UHD", Rowlett "DVDs & Blu-rays")
const mtBlu = (n) => BLU.test(n) && !/dvds?\s*[\/&,]|[\/&,]\s*(blu|br\b|4k)|\band\b/i.test(n);

function selectOptions(html, id) {
  const m = html.match(new RegExp(`<select id="${id}"[\\s\\S]*?</select>`));
  return m ? [...m[0].matchAll(/<option\b[^>]*value="([^"]*)"[^>]*>([^<]*)<\/option>/g)].map(x => [x[1], ent(x[2]).trim()]) : [];
}

// ---- packing commands
const orExpr = (terms) => terms.length === 1 ? terms[0] : "(" + terms[0] + " | " + orExpr(terms.slice(1)) + ")";
const cmdOf = (head, terms) => terms.length ? (head ? head + " & " : "") + orExpr(terms) : head;
// greedy: terms [{t, est}] -> commands, each within MAXCMD characters and (when sizes are known) TARGET titles
function pack(head, items, room = MAXCMD) {
  const out = []; let cur = [], sum = 0;
  for (const it of items) {
    const next = [...cur, it.t];
    if (cur.length && (cmdOf(head, next).length > room || sum + (it.est || 0) > TARGET)) { out.push(cmdOf(head, cur)); cur = [it.t]; sum = it.est || 0; }
    else { cur = next; sum += it.est || 0; }
  }
  if (cur.length) out.push(cmdOf(head, cur));
  return out;
}
const callTerm = (p) => "call:" + p.replace(/ /g, "_");   // "_" is a space; a plain trailing space is trimmed before " | "

// Cut one unit (a medium) into call-number prefixes from its sample. calls: the sample's call numbers (upper case).
// Returns [{t, est}] prefix terms covering every call number made of SAFE characters.
function splitCalls(calls, est, log) {
  const items = [];
  const walk = (prefix, list, e, depth) => {
    if (e <= TARGET || depth > 14) { items.push({ t: callTerm(prefix), est: e }); if (e > HARD) throw permanent(`apollo: a call-number group "${prefix}" still holds ~${Math.round(e)} titles`); return; }
    const by = new Map();
    let ended = 0;
    for (const c of list) { if (c.length <= prefix.length) { ended++; continue; } const ch = c[prefix.length]; if (!by.has(ch)) by.set(ch, []); by.get(ch).push(c); }
    if (ended) log?.(`  apollo: ${ended} sampled call numbers are exactly "${prefix}" and are not read`);
    const chars = new Set([...ALPHA, ...[...by.keys()].filter(ch => SAFE.test(ch))]);
    for (const ch of by.keys()) if (!SAFE.test(ch)) log?.(`  apollo: call numbers "${prefix}${ch}..." cannot be searched (${by.get(ch).length} in the sample)`);
    for (const ch of chars) {
      const sub = by.get(ch) || [];
      const se = e * sub.length / list.length;
      if (sub.length && se > TARGET) walk(prefix + ch, sub, se, depth + 1);
      else items.push({ t: callTerm(prefix + ch), est: se });
    }
  };
  walk("", calls, est, 0);
  return items;
}

const CACHE = new Map();   // lib.id -> plan, so page() can rebuild it when a task comes without its cells
export async function plan(lib, ctx) {
  const res = await ctx.fetch(lib.base + "/catalog/");
  const html = await text(res);
  if (!/advanced_type_medium_1|ApolloCatalog|perform_search/.test(html))
    throw permanent("apollo: the catalog page is not an Apollo catalog (the library may have moved to another system)");

  const media = {};   // medium id -> [f, sure]
  for (const [id, name] of selectOptions(html, "advanced_type_medium_1")) {
    if (!/^\d+$/.test(id)) continue;   // "NONE" (books), "rda:vd" (RDA carrier types: overlap the real media)
    const k = mediumKind(name);
    if (k) { media[id] = [k.f, k.sure ? 1 : 0, name]; ctx.log?.(`  apollo ${lib.host}: medium ${id} "${name}" -> ${k.f}${k.sure ? "" : " (rows decide)"}`); }
  }
  const mt = {};
  for (const [id, name] of selectOptions(html, "advanced_type_mattype_1")) if (/^\d+$/.test(id)) mt[id] = name.replace(/^\d+\s*[—-]\s*/, "");
  const cov = (html.match(/id="image_url_template">\s*<a href="([^"]+)"/) || [])[1];
  const cover = cov ? ent(cov).replace(/\{\{#if[^}]*\}\}[\s\S]*?\{\{\/if\}\}/g, "").replace("{{biblio}}", "{id}") : `https://${lib.host.split(".")[0]}-images.biblionix.com/covers/{id}.jpg`;

  // units: one search term each
  const units = Object.entries(media).map(([id, [f, sure]]) => ({ t: "medium:" + id, id, f, sure, est: 0 }));
  for (const [id, name] of Object.entries(mt))   // games filed by material type (Kyle, Sims: no game medium)
    if (/video ?games?|video-game/i.test(name) && !/equip|console|controller|headphone/i.test(name)) units.push({ t: "mattype:" + id, f: "g", mt: id, est: 0 });
  // no disc medium at all: the library files its discs by material type ("4 - DVD", "7 - Juv DVD": Brenham, Edgewood's 900
  // DVDs, 12.19.26). Every row still has to look like a disc (rowOf).
  const byType = !units.some(u => u.f !== "g");
  if (byType) for (const [id, name] of Object.entries(mt))
    if (/\bdvds?\b|blu-?ray|\bvideos?\b|\bmovies?\b/i.test(name) && !NOT_DISC.test(name) && !GAME.test(name)) units.push({ t: "mattype:" + id, f: mtBlu(name) ? "b" : "d", mt: id, est: 0 });
  if (!units.length) return [];

  const video = units.filter(u => u.f !== "g" || !u.sure);   // what can be big; game media and types are small
  const K = (await keywordCount(lib, ctx, "dvd")) + (await keywordCount(lib, ctx, "blu-ray"));
  ctx.log?.(`  apollo ${lib.host}: keyword dvd + blu-ray = ${K} titles`);
  if (byType && K > HARD) throw permanent(`apollo: ${K} discs filed by material type only, too many for one request`);
  const cells = { b: [], d: [], g: [] };
  const sized = new Set();
  if (K > SMALL && video.length) {
    // sample: titles added in the last 2 years, per group of media, to learn sizes and call numbers
    const since = new Date(Date.now() - WINDOW_DAYS * 864e5).toISOString().slice(0, 10);
    const tail = " & after:" + since;
    const groups = pack("", video.filter(u => u.id).map(u => ({ t: u.t })), MAXCMD - tail.length - 2);
    const S = new Map(), calls = new Map();
    for (const g of groups) {
      const s = await search(lib, ctx, g + tail);
      const seen = new Set(), inGroup = new Set(g.match(/medium:\d+/g));
      for (const r of parseRows(s)) {
        const mids = String(r.mr || "").split("___");
        const u = video.find(v => v.id && mids.includes(v.id) && inGroup.has(v.t));
        if (!u || r.copies === 0) continue;   // on order: no copy, no call number
        if (!calls.has(u.t)) calls.set(u.t, []);
        calls.get(u.t).push(ent(r.c).toUpperCase());
        if (!seen.has(r.b)) { seen.add(r.b); S.set(u.t, (S.get(u.t) || 0) + 1); }
      }
    }
    const total = [...S.values()].reduce((a, b) => a + b, 0);
    ctx.log?.(`  apollo ${lib.host}: sample since ${since}: ${total} titles`);
    for (const u of video) {
      if (!u.id) continue;
      u.est = total ? 1.6 * K * (S.get(u.t) || 0) / total : 0;   // 1.6: Sims DVD came out 4,377 for an estimate of ~2,500
      if (u.est <= TARGET) continue;
      const cs = calls.get(u.t) || [];
      const empty = cs.filter(c => !c.trim()).length;
      if (empty > cs.length * 0.1) {
        if (u.est / 1.6 > HARD) throw permanent(`apollo: medium ${u.id} holds ~${Math.round(u.est / 1.6)} titles without call numbers to split by; one request would pass 60 s`);
        ctx.log?.(`  apollo ${lib.host}: ${u.t} ~${Math.round(u.est / 1.6)}-${Math.round(u.est)} titles, too few call numbers to split by: one request`);
        continue;
      }
      if (empty) ctx.log?.(`  apollo ${lib.host}: ~${Math.round(u.est * empty / cs.length)} titles of ${u.t} have no call number and are not read`);
      const parts = splitCalls(cs.filter(c => c.trim()), u.est, ctx.log);
      ctx.log?.(`  apollo ${lib.host}: ${u.t} ~${Math.round(u.est)} titles -> ${parts.length} call-number prefixes`);
      cells[u.f].push(...pack(u.t, parts));
      sized.add(u.t);
    }
  }
  for (const f of ["b", "d", "g"]) {
    const rest = units.filter(u => u.f === f && !sized.has(u.t)).sort((a, b) => b.est - a.est);
    cells[f].push(...pack("", rest.map(u => ({ t: u.t, est: u.est }))));
  }
  const out = [];
  for (const f of ["b", "d", "g"])   // Blu-ray first: the copier keeps the first row it gets for a title
    if (cells[f].length) out.push({ f, pages: cells[f].length, count: 0, cells: cells[f], media, mt, cover });
  CACHE.set(lib.id, out);
  return out;
}

// ---- rows
const PLAT = [[/switch 2/i, "Switch 2"], [/switch/i, "Switch"], [/playstation ?5|\bps ?5\b/i, "PS5"], [/playstation ?4|\bps ?4\b/i, "PS4"],
  [/playstation ?3|\bps ?3\b/i, "PS3"], [/xbox series/i, "Xbox Series X"], [/xbox one/i, "Xbox One"], [/xbox 360/i, "Xbox 360"],
  [/\bwii u\b/i, "Wii U"], [/\bwii\b/i, "Wii"], [/\b3ds\b/i, "3DS"], [/nintendo ds\b/i, "DS"]];
const clean = (s) => String(s || "").replace(/\s*\[[^\]]*\]/g, "").replace(/\s+\/\s.*$/, "").replace(/\s*[\/:;=,.]+\s*$/, "").replace(/\s+/g, " ").trim();

export function rowOf(a, task) {
  if (a.e || (a.u && a.u !== "0")) return null;                          // e-resources, unlimited (downloadable) copies
  if (a.copies === 0) return null;                                        // on order: no copy yet (and no call number)
  const m = ent(a.m), c = ent(a.c), sl = ent(a.sl), full = ent((a.l ? a.l + " " : "") + a.t);
  const mtn = [a.mt, ...String(a.mt2 || "").split("___")].map(id => task.mt?.[id] || "").join(" | ");
  const mk = String(a.mr || "").split("___").map(id => task.media?.[id]).find(Boolean);
  if (!mk && NOT_DISC.test(m)) return null;   // from a material type search: Rosenberg files board games under "VG — Video Games"
  const game = GAME.test([m, c, mtn].join(" | ")), blu = BLU.test(m) || CALL_BLU.test(c) || /\bblu-?ray\b|\b4k\b/i.test(full) || mtBlu(mtn);
  let f;
  if (mk && mk[1]) f = mk[0] === "d" && blu ? "b" : mk[0];
  else if (game) f = "g";
  else if (blu) f = "b";
  else if (VIDEO.test([m, c, mtn].join(" | ")) && !SKIP.test(m)) f = "d";
  else return null;
  // Apollo joins title parts with " — " ("Volume two, — Safe as houses"); the subtitle follows ": "
  const [head, ...parts] = full.split(/\s+—\s+/);
  const i = head.search(/\s*:\s+/);
  const title = clean(i > 0 ? head.slice(0, i) : head);
  let sub = [i > 0 ? head.slice(i).replace(/^\s*:\s+/, "") : "", ...parts].map(clean).filter(Boolean).join(", ");
  if (sub.length > 100 || /presentation|in association with|a .{0,40}production|\bpresents\b/i.test(sub)) sub = "";   // a credits line, not a subtitle
  if (!title || !/^\d+$/.test(a.b)) return null;
  let plat = "";
  if (f === "g") for (const [re, p] of PLAT) if (re.test([m, c, mtn, full].join(" "))) { plat = p; break; }
  return { id: a.b, title, sub, f, disc: +((a.cp || "").match(/(?:^|\D)((?:1[89]|20)\d\d)(?!\d)/) || [])[1] || 0,
    cover: (task.cover || "").replace("{id}", a.b), avail: a.in ? 1 : 0, holds: 0, subj: "", plat };
}

export async function page(lib, task, n, ctx) {
  let t = task;
  if (!t.cells) t = (CACHE.get(lib.id) || await plan(lib, ctx)).find(x => x.f === task.f);
  const cmd = t?.cells?.[n - 1];
  if (!cmd) return [];
  const by = new Map();
  for (const a of parseRows(await search(lib, ctx, cmd))) {
    const r = rowOf(a, t);
    if (!r) continue;
    const old = by.get(r.id);
    if (!old) by.set(r.id, r);
    else { old.avail = old.avail || r.avail; if (r.f === "b" && old.f === "d") old.f = "b"; }   // one row per shelf location
  }
  return [...by.values()];
}
