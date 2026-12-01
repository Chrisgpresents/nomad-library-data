// Aspen Discovery reader. Public Search API: GET {base}/API/SearchAPI?method=search.
// Same grouped-work id covers every format of a title, so each format is its own task and Blu-ray is copied first
// (the copier keeps the first id). Shelf status is copied only when a record includes available_at; the default
// search fields omit it. A Cloudflare or Anubis page is a hard failure. This reader does not solve that wall.

export const system = "aspen";

// Keep in sync with readers/evidence.mjs (the copier's copy): a reader must be one self-contained ESM, so it
// cannot import a sibling module.
const HEADERS = [["server", "server"], ["retry-after", "retry-after"], ["cf-ray", "cf-ray"]];
const OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4 = new RegExp(`(?<![\\d.])${OCTET}(?:\\.${OCTET}){3}(?!\\.?\\d)`, "g");
const IPV4_CORE = `${OCTET}(?:\\.${OCTET}){3}`;
const H = "[0-9a-fA-F]{1,4}";
const IPV6 = new RegExp(
  "(?<![:.\\w])(?:" +
  `${H}(?::${H}){7}` +
  `|(?:${H}(?::${H}){0,6})?::(?:${H}(?::${H}){0,6})?` +
  `|(?:${H}:){1,4}:${IPV4_CORE}` +
  `|::(?:ffff(?::0{1,4})?:)?${IPV4_CORE}` +
  `)(?![:\\w])(?!\\.[0-9a-fA-F])`,
  "g",
);
const redact = s => s.replace(IPV6, "<address>").replace(IPV4, "<address>");

export function evidence(status, headers, body) {
  const parts = [];
  if (status != null) parts.push("status " + status);
  for (const [name, label] of HEADERS) {
    const v = String(headers?.get?.(name) ?? "").replace(/\s+/g, " ").trim();
    if (v) parts.push(label + " " + v);
  }
  const excerpt = redact(String(body || "")).replace(/\s+/g, " ").trim().slice(0, 200);
  if (excerpt) parts.push(`body: "${excerpt.replace(/"/g, "'")}"`);
  return parts.length ? " [" + parts.join("; ") + "]" : "";
}

const PAGE = 50;
const GAME = /game|playstation|\bps[2-5]\b|xbox|nintendo|switch|\bwii\b|game\s*boy|\b3ds\b/i;
const WALL = /cloudflare|anubis|just a moment|attention required|making sure you|proof.of.work|cf-browser-verification|cf-challenge/i;
const VENDOR = /^(aspendiscovery\.org|(help|community|dev)\.aspendiscovery\.org)$/;
function fail(message, extra, status, headers, body) {
  const suffix = evidence(status, headers, body);
  return Object.assign(new Error(message + suffix), { ...extra, evidence: suffix });
}
// Page mode (public search pages, no /API/) pages until empty; the probe run sets this cap, the only limit on depth.
const RSS_MAX_PAGES = 400;
// Always unioned with the labels the page names; an unknown label simply returns an empty page and is dropped.
// Casing is measured on wwpl.oslri.net: format:"Blu-Ray" answers 5,748 results, format:"Blu-ray" answers 0.
const FIXED_FORMATS = [
  { f: "b", label: "Blu-ray" },   // other Aspen hosts spell it this way
  { f: "b", label: "Blu-Ray" },   // OSLRI's spelling
  { f: "d", label: "DVD" },
  { f: "g", label: "Video Game" },
];

export function libFromUrl(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || !u.hostname.includes(".")) return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  if (VENDOR.test(host)) return null;
  // A member host serves the whole Ocean State Libraries catalog, so every OSLRI host is one copy, not 48.
  if (host === "oslri.net" || host.endsWith(".oslri.net")) return { id: "aspen.catalog.oslri.net", host, base: "https://" + host };
  // Must match readerId() for system "aspen" in nomad-library public/catalog.js.
  const id = ("aspen." + host).replace(/[^a-z0-9._-]/g, "");
  if (!/^aspen\.[a-z0-9][a-z0-9.-]*$/.test(id)) return null;
  // always https, and keep the host as pasted (some libraries only answer on www.); the id drops "www."
  return { id, host, base: "https://" + u.hostname.toLowerCase() };
}

function kind(label) {
  const f = String(label || "").replace(/^\d+#/, "");
  if (GAME.test(f)) return "g";
  if (/blu|uhd|\b4k\b/i.test(f)) return "b";
  if (/dvd/i.test(f)) return "d";
  return "";
}

const slug = s => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "x";

function searchUrl(lib, { page = 1, per = PAGE, field = "", label = "", lookfor = "*:*" } = {}) {
  const q = new URLSearchParams({
    method: "search", lookfor, searchIndex: "Keyword", searchSource: "local",
    pageSize: String(per), page: String(page), sort: "title",
  });
  if (field && label) q.append("filter[]", `${field}:"${label}"`);
  return `${lib.base}/API/SearchAPI?${q}`;
}

async function getJson(ctx, url) {
  const r = await ctx.fetch(url, { headers: { accept: "application/json" } });
  const txt = await r.text();
  if (r && r.ok === false) {
    // Some Aspen sites allowlist who may call the API: the body names the address, so the evidence redacts it.
    if (/API requests?\s+from\s+\S+\s+are forbidden/i.test(txt)) throw fail("aspen catalog refused this address", { permanent: true, status: 403 }, r.status, r.headers, txt);
    const wall = r.status === 401 || r.status === 403 || WALL.test(txt);
    if (wall) throw fail("aspen catalog answered with a bot wall", { permanent: r.status !== 429 && r.status < 500, status: r.status }, r.status, r.headers, txt);
    throw Object.assign(new Error("aspen search " + r.status), { permanent: r.status !== 429 && r.status < 500, status: r.status });
  }
  const body = txt.trimStart();
  if (!body.startsWith("{") && !body.startsWith("[")) {
    if (WALL.test(body)) throw fail("aspen catalog answered with a bot wall", { permanent: true, status: r?.status }, r?.status, r?.headers, body);
    throw new Error("aspen: not JSON");
  }
  try { return JSON.parse(body); } catch { throw new Error("aspen: not JSON"); }
}

// ---- page mode: the public Search/Results page and its RSS view, used only when /API/ answers 403 -----------
function pageUrl(lib, { page = 1, field = "", label = "", lookfor = "*:*", view = "" } = {}) {
  const q = new URLSearchParams({ lookfor, searchIndex: "Keyword", searchSource: "local", sort: "title", page: String(page) });
  if (view) q.set("view", view);   // "rss" = clean server-rendered XML, per item title, link, author, pubDate and a bookcover
  if (field && label) q.append("filter[]", `${field}:"${label}"`);
  return `${lib.base}/Search/Results?${q}`;
}

async function getText(ctx, url, accept) {
  const r = await ctx.fetch(url, { headers: { accept } });
  const txt = await r.text();
  if (r && r.ok === false) {
    if (/API requests?\s+from\s+\S+\s+are forbidden/i.test(txt)) throw fail("aspen catalog refused this address", { permanent: true, status: 403 }, r.status, r.headers, txt);
    const wall = r.status === 401 || r.status === 403 || WALL.test(txt);
    if (wall) throw fail("aspen catalog answered with a bot wall", { permanent: r.status !== 429 && r.status < 500, status: r.status }, r.status, r.headers, txt);
    throw Object.assign(new Error("aspen search " + r.status), { permanent: r.status !== 429 && r.status < 500, status: r.status });
  }
  return { text: txt, status: r?.status, headers: r?.headers };
}

// Only a 403 on the API means "use the search pages"; 429/5xx must stay failures so the copier retries them.
function refused(e) {
  return e?.status === 403 || /^HTTP 403\b/.test(String(e?.message || "")) || (e?.permanent === true && /refused this address/i.test(String(e?.message || "")));
}

// A search page that is not HTML results (Cloudflare's challenge) must fail, never be read as "no discs".
function checkSearchPage(html, status, headers) {
  if (WALL.test(html) && !/filter(?:%5B%5D|\[\])=format/i.test(html)) throw fail("aspen catalog answered with a bot wall", { permanent: true }, status, headers, html);
}

// Aspen renders facets either as links or as checkboxes whose onclick navigates to filter[]=format:"...".
// Scan the page for those values; OSLRI's theme shows no count beside them, so the RSS channel supplies the total.
function formatFacets(html) {
  const found = new Set();
  for (const m of String(html || "").matchAll(/filter(?:%5B%5D|\[\])=(?:format)(?:%3A|:)(?:%22|")([^"<>&]+?)(?:%22|")/gi)) {
    let label = m[1].replace(/\+/g, " ");
    try { label = decodeURIComponent(label); } catch {}
    label = decode(label).replace(/\s+/g, " ").trim();
    if (label && !label.includes('"') && label.length <= 80) found.add(label);
  }
  return [...found];
}

// Format badges on the result rows: <a class="...btn-wrap" href="/Record/..." aria-label="View DVD">DVD</a>.
// The result-title link also points at /Record/, so only the badge (aria-label "View ..." or btn-wrap) counts.
function rowFormatLabels(html) {
  const found = new Set();
  for (const m of String(html || "").matchAll(/<a\b([^>]*href="[^"]*\/Record\/[^"]*"[^>]*)>([\s\S]*?)<\/a>/gi)) {
    const aria = (m[1].match(/aria-label\s*=\s*"View ([^"]+)"/i) || [])[1];
    let label = decode(aria || "").replace(/\s+/g, " ").trim();
    if (!label && !/result-title/i.test(m[1]) && /btn-wrap/i.test(m[1])) label = decode(m[2]).replace(/\s+/g, " ").trim();
    if (label && label.length <= 40 && !label.includes('"')) found.add(label);
  }
  return [...found];
}

const xmlTag = (body, name) => (String(body).match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i")) || [])[1] || "";
const unxml = s => decode(String(s || "").trim().replace(/^<!\[CDATA\[|\]\]>$/g, ""));
const safeId = s => { let id; try { id = decodeURIComponent(String(s || "")).trim(); } catch { id = String(s || "").trim(); } return /^[A-Za-z0-9._-]+$/.test(id) ? id : ""; };

function rssItems(xml) {
  return [...String(xml || "").matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)].map(m => m[1]);
}

function workId(link) {
  let u;
  try { u = new URL(unxml(link)); } catch { return ""; }
  const m = u.pathname.match(/\/GroupedWork\/([^/?#]+)/i);
  return safeId(m ? m[1] : (u.searchParams.get("id") || ""));
}

function pageRow(lib, item, task) {
  const id = workId(xmlTag(item, "link")) || workId(xmlTag(item, "guid"));
  if (!id) return null;
  let title = clean(unxml(xmlTag(item, "title")));
  let sub = "";
  const i = title.indexOf(" : ");
  if (i > 0) { sub = title.slice(i + 3).replace(/[\s.:,]+$/, "").trim(); title = title.slice(0, i).trim(); }
  title = title.replace(/[\s.:,]+$/, "");
  if (!title) return null;
  const m = unxml(xmlTag(item, "pubDate")).match(/\b(19\d\d|20\d\d)\b/);
  const year = m && +m[1] >= 1900 && +m[1] <= new Date().getFullYear() + 1 ? +m[1] : 0;
  return {
    id, title, sub, f: task.f, disc: year,
    cover: `${lib.base}/bookcover.php?id=${encodeURIComponent(id)}&size=medium&type=grouped_work`,
    avail: 0,   // the RSS view carries no shelf status; the copier then marks the whole snap "na", not "all checked out"
    holds: 0, subj: "", plat: task.f === "g" ? String(task.label || "") : "",
  };
}

async function planPages(lib, ctx) {
  let res = await getText(ctx, pageUrl(lib, { lookfor: "*:*" }), "text/html");
  checkSearchPage(res.text, res.status, res.headers);
  let labels = [...new Set([...formatFacets(res.text), ...rowFormatLabels(res.text)])];
  if (!labels.length) {   // some Aspen builds reject *:* on the web front end; one retry with the plain star
    res = await getText(ctx, pageUrl(lib, { lookfor: "*" }), "text/html");
    checkSearchPage(res.text, res.status, res.headers);
    labels = [...new Set([...formatFacets(res.text), ...rowFormatLabels(res.text)])];
  }
  // The fixed list is always unioned in, catalog spellings first: a match-all page can name only DVD, and an
  // unrecognised label returns an empty page, which is dropped below.
  labels = [...new Set([...labels, ...FIXED_FORMATS.map(x => x.label)])];
  const specs = [];
  const seen = new Set();
  for (const label of labels) {
    const f = kind(label);
    if (!f || seen.has(label)) continue;
    seen.add(label);
    specs.push({ f, field: "format", label });
  }
  specs.sort((a, b) => ({ b: 0, d: 1, g: 2 }[a.f] - { b: 0, d: 1, g: 2 }[b.f]) || a.label.localeCompare(b.label));
  const tasks = [];
  for (const s of specs) {
    const got = await getText(ctx, pageUrl(lib, { page: 1, field: s.field, label: s.label, view: "rss" }), "application/rss+xml");
    const xml = got.text;
    if (!/<(rss|rdf:RDF)\b/i.test(xml)) {
      checkSearchPage(xml, got.status, got.headers);
      throw new Error("aspen: not RSS");
    }
    if (!rssItems(xml).length) { ctx.log?.(`${lib.host}: dropping format ${s.label}: empty first page`); continue; }
    // No counts: the RSS channel total is not a reliable filtered total, so the copy pages until an empty page.
    tasks.push({ key: `${s.f}-${slug(s.label)}`, f: s.f, field: s.field, label: s.label, classify: false, mode: "page", pages: RSS_MAX_PAGES });
  }
  return tasks;
}

function facetItems(set, name) {
  const list = set?.[name]?.list ?? set?.[name];
  if (!list) return [];
  return (Array.isArray(list) ? list : Object.values(list)).map(item => {
    const value = String(item?.value ?? item?.display ?? "").replace(/^\d+#/, "").replace(/\s+/g, " ").trim();
    return { value, count: +item?.count || 0 };
  }).filter(x => x.value && !x.value.includes('"') && x.value.length <= 80);
}

function formatField(set) {
  const names = Object.keys(set || {});
  if (names.includes("format")) return "format";
  return names.find(n => /^format_/.test(n) && !n.startsWith("format_category")) || "";
}

function pageSize(data) {
  const n = +data?.paging?.itemsPerPage;
  if (n >= 1 && n <= 200) return Math.min(PAGE, n);
  return PAGE;
}

async function probe(lib, ctx) {
  const first = await getJson(ctx, searchUrl(lib, { lookfor: "*:*" }));
  if (!first.parseError && ((+first.recordCount > 0) || first.facetSet)) return first;
  const second = await getJson(ctx, searchUrl(lib, { lookfor: "*" }));
  return second.parseError ? first : second;
}

export async function plan(lib, ctx) {
  let data;
  try {
    data = await probe(lib, ctx);
  } catch (e) {
    if (!refused(e)) throw e;
    ctx?.log?.(`${lib.host}: search API refused, reading the public search pages instead${e.evidence || ""}`);
    return planPages(lib, ctx);
  }
  const per = pageSize(data);
  const facets = data.facetSet || {};
  const field = formatField(facets);
  const specs = [];
  const push = (f, facet, label, count, classify) => {
    if (!f || !(count > 0)) return;
    specs.push({ f, field: facet, label, count, classify });
  };
  if (field) for (const item of facetItems(facets, field)) push(kind(item.value), field, item.value, item.count, false);
  if (!specs.length) {
    const cat = Object.keys(facets).find(n => n === "format_category" || n.startsWith("format_category_"));
    if (cat) for (const item of facetItems(facets, cat)) {
      const game = GAME.test(item.value), movie = /movie|video|film|dvd|blu/i.test(item.value);
      if (game || movie) push(game ? "g" : "d", cat, item.value, item.count, true);
    }
  }
  const rank = { b: 0, d: 1, g: 2 };
  specs.sort((a, b) => rank[a.f] - rank[b.f] || a.label.localeCompare(b.label));
  const seen = new Set();
  return specs.map(s => {
    let key = `${s.f}-${slug(s.label)}`;
    while (seen.has(key)) key += "x";
    seen.add(key);
    return { key, f: s.f, field: s.field, label: s.label, classify: s.classify, count: s.count, per, pages: Math.max(1, Math.ceil(s.count / per)) };
  });
}

const arr = v => v == null || v === "" ? [] : (Array.isArray(v) ? v : [v]);
const decode = s => String(s || "").replace(/<[^>]+>/g, "").replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
const clean = s => decode(s).replace(/\s*\[[^\]]*\]\s*/g, " ").replace(/\s+\/\s.*$/, "").replace(/\s+/g, " ").trim();

function yearOf(rec) {
  const src = arr(rec.publishDateSort).concat(arr(rec.publishDate)).join(" ");
  const now = new Date().getFullYear() + 1;
  const years = [...src.matchAll(/\b(19\d\d|20\d\d)\b/g)].map(m => +m[1]).filter(y => y >= 1900 && y <= now);
  return years.length ? Math.max(...years) : 0;
}

function subjects(rec) {
  const raw = arr(rec.topic_facet).length ? arr(rec.topic_facet) : arr(rec.subject_facet);
  const out = [];
  for (const s of raw) {
    const t = decode(s).replace(/^\d+#/, "").trim();
    if (t && !out.includes(t)) out.push(t);
    if (out.length >= 8) break;
  }
  return out.join(" | ");
}

function toRow(lib, rec, task) {
  const id = String(rec.id || "").trim();
  if (!/^[A-Za-z0-9._-]+$/.test(id)) return null;
  const formats = arr(rec.format).map(x => decode(x).replace(/^\d+#/, ""));
  let f = task.classify ? "" : task.f;
  if (task.classify) {
    const kinds = formats.map(kind).filter(Boolean);
    f = task.f === "g" ? (kinds.includes("g") ? "g" : "") : (kinds.find(k => k === "b" || k === "d") || "");
  }
  if (!f) return null;
  let title = clean(rec.title_short || rec.title_display || rec.title || "");
  let sub = clean(rec.subtitle_display || "");
  if (!sub) {
    const i = title.indexOf(" : ");
    if (i > 0) { sub = title.slice(i + 3).replace(/[\s.:,]+$/, "").trim(); title = title.slice(0, i).trim(); }
  }
  title = title.replace(/[\s.:,]+$/, "");
  if (!title) return null;
  const avail = arr(rec.available_at).some(x => String(x).trim()) ? 1 : 0;
  const plat = f === "g" ? (formats.find(x => kind(x) === "g") || task.label || "") : "";
  return {
    id, title, sub, f, disc: yearOf(rec),
    cover: `${lib.base}/bookcover.php?id=${encodeURIComponent(id)}&size=medium&type=grouped_work`,
    avail, holds: Math.max(0, parseInt(rec.total_holds, 10) || 0), subj: subjects(rec), plat,
  };
}

// Paging state lives on the task object (WeakMap, never serialised): pages are fetched out of order and retried,
// so the first empty page or the first page that adds no new grouped-work id ends that task for this run.
const PAGERS = new WeakMap();
function pagerFor(task) {
  let s = PAGERS.get(task);
  if (!s) PAGERS.set(task, s = { seen: new Set(), exhausted: false });
  return s;
}

export async function page(lib, task, n, ctx) {
  if (task.mode === "page") {
    // A pause keeps the saved plan, so a cap raised later would leave old page counts: fail before fetching anything,
    // then the copier drops the state and re-plans instead of publishing a copy cut off at the stale depth.
    if (task.pages !== RSS_MAX_PAGES) throw Object.assign(new Error(`aspen: the saved plan for ${task.label} was made with a different page cap (${task.pages} pages, now ${RSS_MAX_PAGES}); a resumed copy would be cut off, so it will be re-planned after this failure`), { permanent: true });
    const st = pagerFor(task);
    if (st.exhausted || n > RSS_MAX_PAGES) return [];
    const got = await getText(ctx, pageUrl(lib, { page: n, field: task.field, label: task.label, view: "rss" }), "application/rss+xml");
    const xml = got.text;
    if (!/<(rss|rdf:RDF)\b/i.test(xml)) {
      checkSearchPage(xml, got.status, got.headers);
      throw new Error("aspen: not RSS");
    }
    const rows = rssItems(xml).map(item => pageRow(lib, item, task)).filter(Boolean);
    if (!rows.length) {
      st.exhausted = true;
      ctx.log?.(`${lib.host} ${task.label}: page ${n} was empty; ending this task`);
      return [];
    }
    const fresh = rows.some(r => !st.seen.has(r.id));
    for (const r of rows) st.seen.add(r.id);
    if (!fresh) {
      // A repeat on page 2 means paging is ignored, and a 20-title copy is worse than no copy: fail so it retries.
      if (n === 2) throw new Error(`aspen: page 2 repeated page 1 for ${task.label}; paging may be ignored`);
      st.exhausted = true;
      ctx.log?.(`${lib.host} ${task.label}: page ${n} added no new ids; ending this task`);
      return [];
    }
    // Titles still arriving at the cap means the copy would be silently truncated, so fail permanently and never
    // return this page: the copier drops the plan and a later run re-plans (and the probe run raises the cap).
    if (n >= RSS_MAX_PAGES) throw Object.assign(new Error(`aspen: ${task.label} still had titles at page ${n}, the ${RSS_MAX_PAGES}-page cap; a copy would be silently cut off`), { permanent: true });
    return rows;
  }
  const data = await getJson(ctx, searchUrl(lib, { page: n, per: task.per || PAGE, field: task.field, label: task.label }));
  const records = data.recordSet || [];
  const rows = [];
  for (const rec of (Array.isArray(records) ? records : Object.values(records))) {
    const row = rec && toRow(lib, rec, task);
    if (row) rows.push(row);
  }
  return rows;
}

export function recordTemplate(lib) {
  return lib.base + "/GroupedWork/{id}";
}

export async function libraryName(lib, ctx) {
  try {
    const r = await ctx.fetch(lib.base + "/", { headers: { accept: "text/html" } });
    if (r?.ok === false) return "";
    const t = await r.text();
    const title = decode((t.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "");
    if (!title || (WALL.test(t) && !/librar/i.test(title))) return "";
    const parts = title.split(/\s*[|·–—]\s*|\s+-\s+/);
    const hit = parts.find(p => /librar/i.test(p)) || (/librar/i.test(title) ? title : "");
    return hit.trim().slice(0, 80);
  } catch { return ""; }
}
