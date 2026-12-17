// Axiell Arena. The DVD searches we tested return 20 records. The numbered links belong to a
// Wicket session, which can expire between requests. Page by record number instead (see axiell.md).
export const system = "axiell";

export function libFromUrl(url) {
  let u; try { u = new URL(url); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null;
  const host = u.hostname === "stadtbibliothek.freiburg.de" ? "www." + u.hostname : u.hostname;
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) return null;
  const root = (u.pathname.match(/^((?:\/[\w.-]+)*\/web\/[\w-]+)/i) || ["", "/web/arena"])[1];
  // The German portals advertise /suche and /results at the root, without /web/arena.
  if (/^(?:hagen\.arena\.axiell\.de|www\.stadtbibliothek\.freiburg\.de)$/.test(host) || /^\/suche(?:[;/]|$)/.test(u.pathname)) {
    return { id: "axiell." + host, host, base: "https://" + host, search: "/suche" };
  }
  const id = "axiell." + host + (root === "/web/arena" ? "" : "_" + root.slice(1).toLowerCase().replace(/[^a-z0-9]+/g, "-"));
  return { id, host, base: "https://" + host + root };
}

export function recordTemplate(lib) {
  return lib.base + "/results?p_p_id=crDetailWicket_WAR_arenaportlet&p_p_lifecycle=1&p_p_state=normal&p_r_p_arena_urn%3Aarena_search_item_id={id}";
}

const entities = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " ", rsquo: "’", ndash: "–", uuml: "ü", auml: "ä", ouml: "ö", szlig: "ß" };
const decode = s => s.replace(/&(amp|quot|apos|lt|gt|nbsp|rsquo|ndash|[auo]uml|szlig|#\d+|#x[\da-f]+);/gi, (_, k) => {
  if (k[0] !== "#") {
    const c = entities[k.toLowerCase()];
    return /^[AUO]uml$/.test(k) ? c.toUpperCase() : c;
  }
  const n = Number(k.slice(1).replace(/^x/i, "0x"));
  return n <= 0x10ffff ? String.fromCodePoint(n) : "";
});
const text = s => decode(s.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
const field = (s, cls) => (s.match(new RegExp('<(div|span|h[1-6])\\b[^>]*class=["\'][^"\']*\\b' + cls + '\\b[^"\']*["\'][^>]*>([\\s\\S]*?)</\\1>', "i")) || [])[2] || "";
const value = (s, cls) => text(field(field(s, cls), "arena-value"));

function cover(s, lib, id) {
  const src = (field(s, "arena-record-cover").match(/<img\b[^>]*\bsrc=["']([^"']+)/i) || [])[1];
  if (!src || /indicator\.gif|wicket|jsessionid|p_auth|no[_-]?image/i.test(src)) return "";
  try {
    const u = new URL(decode(src), lib.base + "/");
    if (u.protocol !== "https:" || u.username || u.password || u.hash) return "";
    if ([...u.searchParams.keys()].some(k => /token|session|auth|wicket|back_url/i.test(k))) return "";
    // Some Arena sites supply a public resourceCover link. Other portlet resources can be session-bound.
    if (/portletResources/i.test(u.pathname)) {
      const p = u.searchParams;
      if (u.origin !== new URL(lib.base).origin || u.pathname !== "/o/arena-portlet/portletResources" ||
          p.get("resource") !== "resourceCover" || p.get("recordId") !== id || new Set(p.keys()).size !== p.size ||
          [...p.keys()].some(k => !["resource", "portalSiteId", "recordId", "agencyName", "width", "height"].includes(k))) return "";
    }
    return u.href;
  } catch {}
  return "";
}

async function get(ctx, url) {
  const r = await ctx.fetch(url, { redirect: "manual" });
  if (!r.ok) throw new Error("Arena HTTP " + r.status);
  return r.text();
}

async function search(lib, query, ctx) {
  const params = new URLSearchParams({
    p_p_id: "searchResult_WAR_arenaportlet", p_p_lifecycle: "1", p_p_state: "normal",
    "p_r_p_arena_urn:arena_facet_queries": "mediaClass_facet=dvd", "p_r_p_arena_urn:arena_search_query": query,
    "p_r_p_arena_urn:arena_search_type": "solr",
  });
  const html = await get(ctx, lib.base + (lib.search || "/search") + "?" + params);
  // In Hagen and Freiburg the hidden sort count is zero even when the results list is full.
  const hits = text(field(html, "feedbackPanelINFO")).match(/\b(?:returned|hat)\s+([\d.,]+)\s+(?:hits?|Treffer ergeben)\.?$/i) ||
    html.match(/<!--Sort according to-->\s*<span\b[^>]*>\s*(\d+)\s*<\/span>/i);
  if (!hits) throw new Error("Arena search has no result count");
  const count = Number(hits[1].replace(/[.,]/g, ""));
  const rows = [];
  for (const s of html.split(/<div\b[^>]*class=["'][^"']*\barena-library-record\b[^"']*["'][^>]*>/i).slice(1)) {
    const id = text(field(s, "arena-record-id"));
    const title = text(field(s, "arena-record-title")).replace(/\s*\/\s+.*$/, "").replace(/\s*\[(dvd|videorecording)\]/ig, "").trim();
    const media = value(s, "arena-record-media");
    // Only simple control numbers can safely go back into an Arena query.
    if (!/^[a-z0-9][a-z0-9_.-]{0,79}$/i.test(id) || !title || !/^dvd\b/i.test(media)) throw new Error("Unexpected Arena DVD record");
    const status = field(s, "arena-record-availability");
    const avail = /\barena-available\b/.test(status) ? 1 : /\barena-(?:unavailable|not-available)\b/.test(status) ? 0 : null;
    const disc = +(value(s, "arena-record-year").match(/(?:19|20)\d{2}/) || [0])[0];
    // Nomad matches a TV series by its main title and shows each season on its own card.
    const season = title.match(/^(.+?)[.,:]\s*((?:Staffel|Season)\s+\d+\.?)$/i);
    rows.push({ id, title: season ? season[1] : title, sub: season ? season[2] : "", f: "d", disc, cover: cover(s, lib, id), avail, holds: 0, subj: value(s, "arena-record-subject"), plat: "" });
  }
  if (new Set(rows.map(r => r.id)).size !== rows.length) throw new Error("Duplicate Arena record numbers");
  if ((count && !rows.length) || rows.length > count) throw new Error("Incomplete Arena search results");
  return { count, rows };
}

export async function plan(lib, ctx) {
  const { count, rows } = await search(lib, "*", ctx);
  if (!count) return [];
  // A detail request per disc can take a minute. Give the copier small units to save between slices.
  const size = rows.some(r => r.avail == null) ? 3 : rows.length;
  return [{ f: "d", count, pages: Math.ceil(count / size), size, rows, ranges: [["*", "*"]] }];
}

// Keep the query short even for a large catalog. Split an interval at an already seen id and exclude
// that id on both sides. The saved plan holds public rows and ranges only, never cookies or Wicket links.
async function more(lib, t, ctx) {
  const seen = new Set(t.rows.map(r => r.id));
  while (t.ranges.length) {
    const [lo, hi] = t.ranges.at(-1);
    const ids = [...seen].filter(id => (lo === "*" || id >= lo) && (hi === "*" || id <= hi));
    const exclude = ids.join(" OR ");
    if (exclude.length > 900) {
      const mid = ids.sort()[Math.floor(ids.length / 2)];
      t.ranges.pop();
      t.ranges.push([lo, mid], [mid, hi]);
      continue;
    }
    const range = lo === "*" && hi === "*" ? "*" : "recordControlNumber:[" + lo + " TO " + hi + "]";
    const { rows, count } = await search(lib, range + " NOT recordControlNumber:(" + exclude + ")", ctx);
    for (const r of rows) {
      if (seen.has(r.id)) throw new Error("Arena repeated a search result");
      seen.add(r.id);
    }
    if (seen.size > t.count || (seen.size === t.count && rows.length < count)) throw new Error("Arena search grew beyond the planned total");
    if (rows.length === count) t.ranges.pop();
    if (rows.length) { t.rows.push(...rows); return; }
  }
  throw new Error("Arena search ended before the advertised total");
}

// The search list can contain only a loading icon. The plain record gives the counts without a session.
// Bedford's CSS names are misleading: arena-availsummary-available actually counts this year's loans.
async function availability(lib, row, ctx) {
  if (row.avail != null) return row;
  const html = await get(ctx, recordTemplate(lib).replace("{id}", encodeURIComponent(row.id)));
  const available = ["arena-availsummary-loans", "arena-availsummary-available"]
    .map(cls => text(field(html, cls)).match(/^(?:Available|Verfügbar|Ausleihbar):\s*(\d+)$/i)).find(Boolean);
  if (text(field(html, "arena-record-id")) !== row.id || !available) throw new Error("Missing Arena availability for this record");
  const holds = value(html, "arena-availsummary-reservations");
  if (holds && !/^\d+$/.test(holds)) throw new Error("Unexpected Arena reservation count");
  row.avail = +available[1] > 0 ? 1 : 0;
  row.holds = +holds || 0;
  return row;
}

// Two copier tasks can ask for the same next search page at once.
const loading = new WeakMap();
export async function page(lib, t, n, ctx) {
  const start = (n - 1) * t.size, end = Math.min(n * t.size, t.count);
  while (t.rows.length < end) {
    if (!loading.has(t)) loading.set(t, more(lib, t, ctx).finally(() => loading.delete(t)));
    await loading.get(t);
  }
  const rows = t.rows.slice(start, end);
  for (const row of rows) await availability(lib, row, ctx);
  return rows;
}
