// node readers/try-axiell.mjs <catalog link>   (the Bedfordshire check takes about 4 minutes)
import { makePolite } from "../polite.mjs";
import * as R from "./axiell.mjs";

const lib = R.libFromUrl(process.argv[2] || "https://beds-arena.culturalservices.net/web/arena/search");
if (!lib) throw new Error("Expected a public Arena catalog URL");
const polite = makePolite({
  log: console.log,
  fetch: (url, init) => fetch(url, { ...init, headers: { "User-Agent": "NomadLibrary/1.0 (+https://library.nomadovernormal.com/for-libraries)" } }),
});
const ctx = { log: console.log, fetch: (url, init) => polite.request(lib.host, url, init) };
for (const t of await R.plan(lib, ctx)) {
  console.log(lib.id, t.count, "DVDs,", t.rows.length, "per search,", t.pages, "copier batches");
  console.log((await R.page(lib, t, 1, ctx)).slice(0, 3));
}
