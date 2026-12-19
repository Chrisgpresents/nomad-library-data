// What a catalog already answered during a reader's plan step, kept in the library's saved progress (12.19.26).
// The plan (counting formats, splitting year ranges) keeps to the slice's time budget, and a plan cut short used to be
// thrown away and redone next slice. A catalog whose robots.txt asks 180 s between requests fits ~5 requests in a slice,
// so a plan that needs 10 never finished and the catalog got the same first 5 questions every slice, for nothing
// (Forsyth 21 slices in a row on 12.18.26; 141 Vega catalogs ask for 180 s). Now a resumed plan reads those answers
// from the tape and only asks the catalog what it hasn't been asked yet.
import zlib from "node:zlib";
const MAX_AGE = 2 * 864e5, MAX_BYTES = 8e6, SESSION_REDO = 4;
const keyOf = (url, init = {}) => (init.method || "GET") + " " + url + (typeof init.body === "string" ? " " + init.body : "");

function replay(e) {
  if (e.err) throw Object.assign(new Error(e.err), { permanent: true });
  const r = new Response([204, 205, 304].includes(e.s) ? null : zlib.gunzipSync(Buffer.from(e.z, "base64")), { status: e.s, headers: e.h });
  Object.defineProperty(r, "url", { value: e.u });
  return r;
}
// st.tape holds the answers; fetch is the real (paced) one. Returns a fetch for the plan step.
export function tapeFetch(st, fetch, now = Date.now) {
  if (!st.tape || now() - st.tape.at > MAX_AGE) st.tape = { at: now(), bytes: 0, e: [] };
  const T = st.tape;
  // A search session (Polaris: a cookie handed out by the search itself) may be gone by the next slice, and an answer
  // without it can look like "no hits". If the last session started only a few requests ago, that search is asked again
  // (once: a slice that only fits that one search must not redo it forever).
  for (let i = T.e.length - 1, n = 1; i >= 0 && n <= SESSION_REDO; i--, n++) if (T.e[i].ses) { if (T.cut !== i) { T.cut = i; T.e.length = i; } break; }
  T.bytes = T.e.reduce((n, e) => n + (e.z?.length || 0), 0);
  const left = new Map();   // the same question asked twice gets its 1st and 2nd answer, in order
  for (const e of T.e) left.set(e.k, [...(left.get(e.k) || []), e]);
  return async (url, init = {}) => {
    const k = keyOf(url, init), old = left.get(k)?.shift();
    if (old) return replay(old);
    let r;
    // a missing page is an answer too (Polaris looks at two addresses); a rest, a block or a timeout is not kept
    try { r = await fetch(url, init); }
    catch (e) { if (e.permanent && !e.resting && !e.declined && /^HTTP 40[04]\b/.test(e.message)) T.e.push({ k, err: e.message }); throw e; }
    const body = Buffer.from(await r.arrayBuffer()), z = zlib.gzipSync(body).toString("base64");
    const set = r.headers.getSetCookie?.() || [], sent = Object.entries(init.headers || {}).some(([h, v]) => /^cookie$/i.test(h) && v);
    const h = [...r.headers].filter(([n]) => !/^(set-cookie|content-encoding|content-length|transfer-encoding|connection)$/i.test(n)).concat(set.map(c => ["set-cookie", c]));
    const e = { k, s: r.status, u: r.url || url, h, z, ...(set.length && !sent ? { ses: 1 } : {}) };
    if (T.bytes + z.length <= MAX_BYTES) { T.e.push(e); T.bytes += z.length; }
    return replay(e);
  };
}
