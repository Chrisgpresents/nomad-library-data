// Sierra / Millennium classic WebPAC reader ("classic catalog": /search/X, /record=b1234567).
// Flow: GET {base}/search/X (the Advanced Keyword form) lists the library's own material types (<select name="m">);
// plan() runs a keyword search for "*" limited to each video type (SORT=D, relevance) to count it; page() fetches the
// browse URL the WebPAC itself links to: /search?/X*&m=g&SORT=D/X*&m=g&SORT=D&SUBKEY=*/<start>%2C<total>%2C<total>%2CB/browse
// It is URL-only: no cookie, no session, so pages are idempotent and can be fetched in any order.
// Sort D (relevance) on purpose: title sort (AX) and date sort stop at the server's sort limit (Cincinnati: 32,000),
// while the relevance list pages to its real end (36,942 DVDs). The real size is the "entries 1-N" line of the list.
export const system = "sierra";
const DEFAULT_PER = 50;   // brief results per page; the server sets it (no URL parameter). plan() measures it per library.

// ---- links
// id = "sierra.<host>" (lowercase, "www." dropped), + "_s<N>" only when the link names a search scope:
// "/search~S3/...", "/record=b123~S3", "/patroninfo~S3", or "?searchscope=3".
export function libFromUrl(url) {
  let u;
  const s = String(url || "").trim();
  try { u = new URL(s); } catch { try { u = new URL("https://" + s); } catch { return null; } }
  if (!/^https?:$/.test(u.protocol) || !u.hostname.includes(".")) return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  let path = u.pathname;
  try { path = decodeURIComponent(path); } catch {}
  const scope = (path.match(/~S(\d{1,3})(?![0-9])/i) || [])[1] || (/^\d{1,3}$/.test(u.searchParams.get("searchscope") || "") ? u.searchParams.get("searchscope") : "");
  const sc = scope ? String(+scope) : "";
  return { id: "sierra." + host + (sc ? "_s" + sc : ""), host, base: "https://" + u.hostname.toLowerCase(), scope: sc };
}
const scopeOf = (lib) => lib.scope ?? ((lib.id.match(/_s(\d+)$/) || [])[1] || "");
const sPath = (lib) => (scopeOf(lib) ? "~S" + scopeOf(lib) : "");

// {id} = the bib record number with its "b" and without the check digit, as the list gives it ("b1935053").
export function recordTemplate(lib) { return `${lib.base}/record={id}${sPath(lib)}`; }

// ---- fetch
const dec = (s) => String(s).replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&quot;/g, '"').replace(/&apos;|&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
async function getText(ctx, url) {
  const r = await ctx.fetch(url, { headers: { accept: "text/html" } });
  if (r.status >= 400 || r.ok === false) throw new Error("sierra: HTTP " + r.status + " " + url.replace(/^https?:\/\/[^/]+/, "").slice(0, 60));
  return await r.text();
}

// ---- formats: the library's own material type codes, read from the m= menu of the Advanced Keyword form
// catalogs whose search form shows no type menu but whose searches take the m= codes all the same, as their own lists show
// them: Las Vegas-Clark County (12.19.26: m=g is 44,245 titles, every one with the "DVDS" picture)
// 12.20.26: q = Blu-ray (1,011), found by asking one page per code. Games: not b f h j k m n o q r u v w x y 2 5 (u is picture books)
const NO_MENU = { "ilsdb.lvccld.org": '<select name="m"><option value="g">DVD</option><option value="q">Blu-ray</option></select>' };
// lists that show no cover but link each title to Content Cafe with its disc number (ItemKey=): the number goes to the
// library's own Syndetics account, the one its BiblioCommons covers came from. Without it 8,011 new Las Vegas titles had none.
const CC_CLIENT = { "ilsdb.lvccld.org": "lvcclibdist" };
const FORM = new Map();
async function form(lib, ctx) {
  if (FORM.has(lib.id)) return FORM.get(lib.id);
  const t = await getText(ctx, `${lib.base}/search${sPath(lib)}/X`);
  let sel = t.match(/<select[^>]*\bname="?m"?[\s>][\s\S]*?<\/select>/i)?.[0] || "", menu = "";
  // some libraries put their disc types in another menu (Pima County: f=, "p" = DVD). measure() checks it is obeyed.
  if (!sel) for (const m of t.matchAll(/<select[^>]*\bname="?(\w+)"?[\s>][\s\S]*?<\/select>/gi))
    if (!/^(searchscope|l|sort\w*|fieldLimit\d|boolean\d)$/i.test(m[1]) && [...m[0].matchAll(/<option[^>]*>([^<]*)/gi)].some((o) => kind(dec(o[1])) === "d")) { sel = m[0]; menu = m[1] === "F" ? "" : m[1] + "="; break; }   // a menu named "F" belongs to the limit form: searches take the same codes as m= and ignore F= (Jefferson County, CO)
  if (!sel && NO_MENU[lib.host]) { sel = NO_MENU[lib.host]; menu = ""; }
  if (!sel) { const e = new Error("sierra: no material type menu on /search/X (not a classic WebPAC, or a bot wall)"); e.permanent = /<html/i.test(t); throw e; }
  const opts = [...sel.matchAll(/<option[^>]*value="?([^">]*)"?[^>]*>([^<]*)/gi)].map((m) => ({ v: m[1].trim(), l: dec(m[2]) })).filter((o) => o.v && o.v !== "-");
  const out = { b: [], d: [], g: [], labels: opts, title: dec(t.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || "") };
  for (const o of opts) { const f = kind(o.l); if (f) out[f].push(menu + o.v); }
  // no DVD type at all, only one for every kind of video ("VIDEO/MOVIES" at East Orange, "PROJ MEDIUM" at the 49-99 system
  // around Stockton: 36,471 titles): that list is read, and a title counts when its copies say DVD or Blu-ray
  if (!out.d.length) { out.d = opts.filter((o) => ANY_VIDEO.test(o.l)).map((o) => menu + o.v); out.mixed = out.d.length > 0; }
  FORM.set(lib.id, out);
  return out;
}
const ANY_VIDEO = /^(videos?|movies?|films?|movies? ?(and|&|\/) ?(tv|television)( shows?| series)?|video ?\/ ?(movies?|films?)|(movies?|films?) ?\/ ?videos?|videorecordings?|proj(ected)?\.? ?(medium|media)|visual materials?)$/i;
// "DVD", "DVDs", "Adult DVD", "Blu Ray", "BLU-RAY", "4K UHD", "Video Game", "VIDEO GAME". Not "E-VIDEO", "Downloadable
// Video", "VHS", "VIDEO/FILM" (MARINet: local VHS and 16 mm), "Book/DVD", "Audiobook on DVD", "CD-ROM", "Toys".
export function kind(label) {
  const s = String(label).toLowerCase();
  if (/video ?games?|\bgames? ?(console|disc)|^games?$|nintendo|playstation|xbox/.test(s) && !/board|card|table ?top/.test(s)) return "g";
  if (/download|e-?video|stream|online|electronic|e-?resource|vhs|cassette|book|audio|music|kit|player|equipment|playaway|cd-?rom/.test(s)) return "";
  if (/dvd-?rom/.test(s)) return "";
  if (/blu-? ?ray|bluray|\b4k\b|\buhd\b/.test(s)) return "b";
  if (/\bdvds?\b/.test(s)) return "d";
  return "";
}

// ---- the result list
// q: the search key exactly as the WebPAC writes it in its own paging links: "X*&m=h&SORT=D" (+ "&Da=2010&Db=2017")
// a type from another menu than m= carries its menu's name: "f=p" at Pima County
const pair = (m) => /^\w+=/.test(m) ? m : "m=" + encodeURIComponent(m);
const qOf = (lib, m, da = "", db = "") => `X*${scopeOf(lib) ? "&searchscope=" + scopeOf(lib) : ""}&${pair(m)}&SORT=D` + (da || db ? `&Da=${da}&Db=${db}` : "");
const listUrl = (lib, part, start) => {
  const q = qOf(lib, part.m, part.da, part.db);
  return `${lib.base}/search${sPath(lib)}?/${q}/${q}&SUBKEY=*/${start}%2C${part.count}%2C${part.count}%2CB/browse`;
};
const searchUrl = (lib, m, da = "", db = "") => `${lib.base}/search${sPath(lib)}/X?SEARCH=%2A${scopeOf(lib) ? "&searchscope=" + scopeOf(lib) : ""}&${pair(m)}&SORT=D` + (da || db ? `&Da=${da}&Db=${db}` : "");
// size of the list: the relevance group lines "entries 1-36942" when shown (the "N results found" line stops at a
// display limit, 32,000 at Cincinnati, while that list goes on to 36,942), else "N results found" / "KEYWORDS (1-50 of N)".
export function totalOf(t) {
  let n = 0;
  for (const m of t.matchAll(/entries\s+\d[\d,]*\s*-\s*(\d[\d,]*)/gi)) n = Math.max(n, +m[1].replace(/,/g, ""));
  if (n) return { count: n, sure: true };
  const m = t.match(/([\d,]+)\s+results?\s+found/i) || t.match(/\(\s*\d[\d,]*\s*-\s*\d[\d,]*\s+of\s+([\d,]+)\s*\)/i);
  return { count: m ? +m[1].replace(/,/g, "") : 0, sure: false };
}
// A list cut at the server's result limit shows a round number (32,000 at eiNetwork, where paging past it answers
// nothing). Such a list is read in publication-year slices (Da/Db), each under the limit.
const capped = (c) => !c.sure && c.count >= 10000 && c.count % 1000 === 0;
const isList = (t) => /results?\s+found|entries\s+\d|KEYWORDS\s*\(|No matches found|NO ENTRIES FOUND|briefcit/i.test(t);

// one block per title: split at the brief citation row (class="briefcitRow" / "briefCitRow"), else at the entry anchors
function blocks(t) {
  let parts = t.split(/class="briefcitRow"/i);
  if (parts.length < 2) parts = t.split(/<a name=['"]?anchor_\d+['"]?/i);
  return parts.slice(1);
}
const ID = /(?:name="save"\s+value="|[?&]save=|requestbrowse~|record=)(b\d{5,9})\b/i;
const ON_SHELF = /^(available|check shelf|check shelves|checked in|in library|on shelf|not checked out)\b/i;
const BLU = /blu-? ?ray|bluray|\b4k\b|\buhd\b/i;
const PLAT = [[/switch 2/i, "Switch 2"], [/switch/i, "Switch"], [/playstation ?5|\bps5\b/i, "PS5"], [/playstation ?4|\bps4\b/i, "PS4"], [/playstation ?3|\bps3\b/i, "PS3"],
  [/xbox series/i, "Xbox Series X"], [/xbox one/i, "Xbox One"], [/xbox 360/i, "Xbox 360"], [/\bwii u\b/i, "Wii U"], [/\bwii\b/i, "Wii"], [/\b3ds\b/i, "3DS"], [/\bnintendo ds\b/i, "DS"]];
const MAXY = new Date().getFullYear() + 1;
const year = (s) => { for (const m of String(s).matchAll(/(?<![\d-])(1[89]\d\d|20\d\d)(?![\d-])/g)) if (+m[1] >= 1900 && +m[1] <= MAXY) return +m[1]; return 0; };

export function splitTitle(raw) {
  let t = dec(raw).replace(/\s*\[[^\]]*\]/g, "").replace(/\s*\(motion picture[^)]*\)/gi, "").replace(/\s*\((?:dvd|blu-? ?ray|bluray|4k[^)]*|video ?game|[^)]*videorecording)[^)]*\)/gi, "").replace(/\s+\/\s.*$/, "").replace(/\s*\/\s*$/, "").replace(/\s+/g, " ").trim();
  let sub = "";
  const i = t.search(/\s:\s|:\s/);
  if (i > 1) { sub = t.slice(i).replace(/^\s*:\s*/, ""); t = t.slice(0, i); }
  return [t.replace(/[\s.,;:=/]+$/, ""), sub.replace(/[\s.,;:=/]+$/, "")];
}

// mixed: a list of every kind of video, so a title needs a sign that it is a disc
const DISC = /dvd|blu-? ?ray|video ?dis[ck]/i;
export function rowsOf(t, f, mixed = false, ccClient = "") {
  const rows = [], seen = new Set();
  rows.left = 0;   // titles on this page that aren't discs: the copier takes them off the number it expects
  for (const b of blocks(t)) {
    const id = b.match(ID)?.[1];
    if (!id || seen.has(id)) continue;
    const tl = b.match(/<a\s[^>]*href="[^"]*frameset[^"]*"[^>]*>([\s\S]*?)<\/a>/i) || b.match(/briefcitTitle[^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>/i)
      || b.match(/<a\s[^>]*href="[^"]*record=b\d+[^"]*"[^>]*>([\s\S]*?)<\/a>/i);
    if (!tl) continue;
    const raw = dec(tl[1]);
    const [title, sub] = splitTitle(raw);
    if (!title) continue;
    seen.add(id);
    // details: from the title link to the ratings / copies table (publisher line, edition, call number)
    const after = b.slice(b.indexOf(tl[0]) + tl[0].length);
    const detail = dec(after.split(/briefcitRatings|class="bibItems|rategroup|View Locations|briefcitRequest/i)[0]);
    const items = [...b.matchAll(/<tr[^>]*bibItemsEntry[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => dec(c[1])));
    const media = [...b.matchAll(/briefcitMedia[\s\S]{0,200}?(?:alt="([^"]*)"|>\s*([^<\s][^<]*)<)/gi)].map((m) => m[1] || m[2] || "").join(" ");
    const calls = items.map((c) => c.slice(0, -1).join(" ")).join(" ");
    const hay = [raw, detail, media, calls].join(" ");
    if (mixed && !DISC.test(hay)) { rows.left++; continue; }   // a tape, a 16 mm film, a streaming title
    const disc = year(detail) || year(b.match(/<b>\s*((?:1[89]|20)\d\d)\s*<\/b>/)?.[1] || "");
    let cover = (b.match(/<img[^>]*src="(https?:\/\/[^"]*(?:syndetics|contentcafe|chilifresh|amazon|googleusercontent|books\.google|bookcover|jacket|covers?\.)[^"]*)"/i) || [])[1] || "";
    // skins that show the library's own /bookjacket proxy wrap it in a link to the Syndetics cover (Allegheny,
    // Central Arkansas, Chapel Hill): <a href="http://syndetics.com/index.aspx?isbn=...&client=..."><img src="/bookjacket?recid=...">
    if (!cover) cover = ((b.match(/<a[^>]*href="((?:https?:)?\/\/[^"]*syndetics\.com\/[^"]*)"/i) || [])[1] || "").replace(/^\/\//, "https://");
    if (!cover && ccClient) { const k = (b.match(/contentcafe[^"]*[?&](?:amp;)?ItemKey=(\d{9}[\dX]|\d{12,13})(?=[&"])/i) || [])[1]; if (k) cover = `https://secure.syndetics.com/index.aspx?isbn=${k.length === 12 ? "" : k}/MC.GIF&client=${ccClient}&upc=${k.length === 12 ? k : ""}`; }
    cover = cover.replace(/&amp;/g, "&").replace(/^http:/, "https:").replace(/\/SC\.gif/i, "/MC.GIF");
    if (/syndetics/i.test(cover) && /isbn=\/|isbn=&|isbn=$/i.test(cover) && !/upc=\d/i.test(cover) && !/oclc=\d/i.test(cover)) cover = "";
    const avail = items.some((c) => ON_SHELF.test(c[c.length - 1] || "")) ? 1 : 0;
    let ff = f;
    if (f === "d" && BLU.test(hay)) ff = "b";   // Blu-rays filed under the DVD type
    let plat = "";
    if (ff === "g") for (const [re, p] of PLAT) if (re.test(hay)) { plat = p; break; }
    const holds = +(dec(b).match(/(\d+) holds? on (?:first copy returned|\d+ cop)/i) || [])[1] || 0;   // "3 holds on first copy returned of 2 copies"
    rows.push({ id, title, sub, raw: raw + " | " + detail, type: media, f: ff, disc, cover, avail, holds, subj: "", plat });
  }
  return rows;
}

// ---- plan / page
async function measure(lib, m, ctx, da = "", db = "") {
  const t = await getText(ctx, searchUrl(lib, m, da, db));
  if (!isList(t) && /<select[^>]*\bname="?m"?[\s>]/i.test(t)) return { count: 0, sure: true, per: DEFAULT_PER };   // nothing of this type: the search form again (Poudre River)
  if (/=/.test(m) && /name="searchlimits"/i.test(t) && !(t.match(/name="searchlimits"\s+value="([^"]*)"/i)?.[1] || "").includes(m)) throw Object.assign(new Error("sierra: the catalog ignores its own format menu"), { permanent: true });   // Jefferson County: every book
  if (!isList(t)) throw new Error("sierra: the keyword search did not answer a result list (" + t.length + " bytes)");
  const c = totalOf(t);
  const shown = new Set([...t.matchAll(/name=['"]?anchor_(\d+)/gi)].map((x) => x[1])).size || rowsOf(t, "d").length;
  c.books = booksOnly(t);
  c.per = c.count > shown && shown >= 10 ? shown : DEFAULT_PER;   // a full first page shows the page size
  return c;
}
// a menu older than the catalog: at Cambridge, Ontario "DVD" answers 9,722 picture books and the discs are under "Video"
// (it was read twice in full for nothing). Every title's own type picture says book and none has a sign of a disc.
export function booksOnly(t) {
  const b = blocks(t);
  return b.length >= 5 && b.every((x) => !DISC.test(x)) && b.filter((x) => [...x.matchAll(/<img[^>]*\balt="([^"]*)"/gi)].some((m) => /\bbooks?$/i.test(m[1].trim()))).length >= b.length * 0.6;
}
const SLICES = [["", 1979], [1980, 1999], [2000, 2004], [2005, 2009], [2010, 2014], [2015, 2019], [2020, ""]];
async function slices(lib, m, ctx, lo, hi, out) {
  const c = await measure(lib, m, ctx, lo, hi);
  const a = lo || 1900, z = hi || MAXY;
  if (capped(c) && z > a) {
    const mid = Math.floor((a + z) / 2);
    await slices(lib, m, ctx, lo, mid, out);
    await slices(lib, m, ctx, mid + 1, hi, out);
  } else if (c.count) {
    if (capped(c)) ctx.log(`  sierra ${lib.host}: m=${m} year ${lo}-${hi} alone fills the result limit (${c.count}): copy of it is partial`);
    out.push({ m, da: lo, db: hi, count: c.count, per: c.per, pages: Math.ceil(c.count / c.per) });
  }
}
export async function plan(lib, ctx) {
  const fm = await form(lib, ctx), out = [];
  for (const f of ["b", "d", "g"]) {   // Blu-ray first: the copier keeps the first row it sees for an id
    const parts = [];
    let types = fm[f], mixed = f === "d" && fm.mixed;
    for (let i = 0; i < types.length; i++) {
      const m = types[i], c = await measure(lib, m, ctx);
      if (!c.count) continue;
      if (c.books) {
        ctx.log(`  sierra ${lib.host}: the menu's type ${m} lists books, left out`);
        if (f === "d" && !mixed) { mixed = true; types = [...types, ...fm.labels.filter((o) => ANY_VIDEO.test(o.l)).map((o) => o.v)]; }
        continue;
      }
      if (!capped(c)) { parts.push({ m, count: c.count, per: c.per, pages: Math.ceil(c.count / c.per) }); continue; }
      const sl = [];
      for (const [lo, hi] of SLICES) await slices(lib, m, ctx, lo, hi, sl);
      ctx.log(`  sierra ${lib.host}: m=${m} list stops at ${c.count}; read in ${sl.length} year slices = ${sl.reduce((a, p) => a + p.count, 0)} titles (records with no year are not reachable this way)`);
      parts.push(...sl);
    }
    if (mixed) for (const p of parts) p.mixed = 1;
    if (parts.length) out.push({ f, pages: parts.reduce((a, p) => a + p.pages, 0), count: parts.reduce((a, p) => a + p.count, 0), parts });
  }
  if (!out.length) ctx.log(`  sierra ${lib.host}: no DVD, Blu-ray or game type in the m= menu: ${fm.labels.map((o) => o.v + "=" + o.l).join(", ")}`);
  return out;
}

export async function page(lib, task, n, ctx) {
  const parts = task.parts || (await plan(lib, ctx)).find((t) => t.f === task.f)?.parts || [];
  let local = n, part = null;
  for (const p of parts) { if (local <= p.pages) { part = p; break; } local -= p.pages; }
  if (!part) return [];
  const t = await getText(ctx, listUrl(lib, part, (local - 1) * part.per + 1));
  if (!isList(t)) throw new Error("sierra: page " + n + " did not answer a result list (" + t.length + " bytes)");
  const rows = rowsOf(t, task.f, !!part.mixed, CC_CLIENT[lib.host]);
  // Cincinnati's list shows a disc's UPC cut to its first 10 digits in the isbn slot ("isbn=8839298466" for UPC
  // 883929846672): Syndetics answers a blank for it. A real ISBN-10 passes its check digit; for one that fails, the
  // record page's "Standard No." holds the whole UPC (12.18.26: 3,542 Cincinnati discs had title cards for this).
  let looked = 0;
  for (const r of rows) {
    const cut = cutUpc(r.cover);
    if (!cut || looked >= MAX_LOOKUPS || ctx.hasCover?.(r.id) || (ctx.deadline && Date.now() > ctx.deadline - 60e3)) continue;
    looked++;
    try {
      const rec = await getText(ctx, recordTemplate(lib).replace("{id}", r.id));
      const upc = standardNos(rec).find((x) => x.length >= 12 && x.startsWith(cut));
      r.cover = upc ? r.cover.replace(/isbn=[^/&]*/i, "isbn=").replace(/&upc=[^&]*/i, "") + "&upc=" + upc : "";
    } catch (e) { if (e.budget) throw e; }
  }
  return rows;
}
const MAX_LOOKUPS = 25;   // record pages per list page; the rest wait for the next refresh (fixed ones are remembered)
export function isbn10ok(s) { let t = 0; for (let i = 0; i < 10; i++) t += (10 - i) * (/x/i.test(s[i]) ? 10 : +s[i]); return t % 11 === 0; }
// the 10 digits a Syndetics link carries as isbn when they are not a real ISBN-10 (a cut-off UPC), else ""
export function cutUpc(cover) {
  if (!/syndetics/i.test(cover || "") || /upc=\d/i.test(cover)) return "";
  const i = (cover.match(/isbn=(\d{9}[\dX])(?![\dX])/i) || [])[1] || "";
  return i && !isbn10ok(i) ? i : "";
}
// "ISBN" too: Yolo County files the disc number there (031398351078), so 6,437 of its titles had a dead cover link (12.28.26)
export function standardNos(t) {
  const out = [];
  for (const m of t.matchAll(/bibInfoLabel">\s*(?:Standard No\.|UPC|Music No\.|ISBN)\s*<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/gi)) for (const d of m[1].matchAll(/\d{12,14}/g)) out.push(d[0]);
  return out;
}

const GENERIC = /^(millennium|sierra|webpac|web ?opac|innopac|encore|classic)?\s*(web\s*)?(library\s*)?(catalog|opac)?$/i;
export async function libraryName(lib, ctx) {
  const t = (await form(lib, ctx)).title;
  const name = t.replace(/^hosted:\s*/i, "").replace(/\s*\/.*$/, "").replace(/\s*(advanced keyword search|keyword search|web catalog|online catalog|catalog)\s*$/i, "").trim();
  return name && !GENERIC.test(name) && !/millennium|webpac/i.test(name) ? name : "";
}
