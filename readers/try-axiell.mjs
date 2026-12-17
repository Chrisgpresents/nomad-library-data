// node readers/try-axiell.mjs <catalog link>   (about 4 minutes at a 60 s Crawl-delay)
import { makePolite } from "../polite.mjs";
import * as R from "./axiell.mjs";

const lib = R.libFromUrl(process.argv[2] || "https://beds-arena.culturalservices.net/web/arena/search");
if (!lib) throw new Error("Expected a public Arena catalog URL");
let requests = 0;
const polite = makePolite({
  log: console.log,
  async fetch(url, init) {
    const start = Date.now();
    const r = await fetch(url, { ...init, redirect: "manual", headers: { "User-Agent": "NomadLibrary/1.0 (+https://library.nomadovernormal.com/for-libraries)" } });
    console.log(++requests, new URL(url).pathname, r.status, Date.now() - start, "ms");
    return r;
  },
});
const ctx = { log: console.log, fetch: (url, init) => polite.request(lib.host, url, init) };
for (const t of await R.plan(lib, ctx)) {
  console.log(lib.id, t.count, "DVDs,", t.rows.length, "per search,", t.pages, "copier batches");
  console.log((await R.page(lib, t, 1, ctx)).slice(0, 3));
  console.log("record link:", R.recordTemplate(lib));
}
