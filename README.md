# nomad-library-data
The library copier behind [Nomad Library](https://library.nomadovernormal.com). Site code, issues and the contributor guide: [Chrisgpresents/nomad-library](https://github.com/Chrisgpresents/nomad-library).

**Want your library's catalog system supported?** Write a reader: start with [readers/README.md](readers/README.md) (the interface) and a working reader like [readers/vega.mjs](readers/vega.mjs), test it with `node test/e2e.mjs`, and open a pull request here. Find your system's issue under [library-request](https://github.com/Chrisgpresents/nomad-library/labels/library-request). Readers must stay polite: the copier paces every request for you (see "How the copier treats a library's catalog" below), and a reader never gets around bot protection a library has put up.

Licensed under the [GNU AGPL v3](LICENSE).

Weekly copies of public library catalogs for https://library.nomadovernormal.com.

## The weekly rotation (since 11.21.26)
The BiblioCommons gateway refuses GitHub's address after ~35 to 65 requests in a row, at any pace (since 11.10.26).
So the copier tiptoes instead of copying live:
- One burst of at most 30 gateway requests, then none for an hour; at most 300 a day (`GW_BURST`, `GW_GAP_MIN`, `GW_DAY_MAX`).
- Each day it tops up the oldest 1/7 of the BiblioCommons copies (198 libraries = 29 a day), plus any copy older than
  7 days, so every library gets its new Blu-rays, DVDs and games, and the shelf status and holds of those newest
  titles, about once a week (`ROTATION_DAYS`). A top-up reads each format newest first until a page brings nothing new,
  at most 10 pages a format, so one top-up fits in one burst.
- A top-up always rewrites the copy, so its `finished` time is when the library was last read: the site shows it as
  "updated <date>".
- A 403 ends the burst at once. No probing: the next burst waits 3 hours and is 5 requests smaller (never under 10).
  Every block is in `status.json` under `gateway.blocks`; each day's totals are under `gateway.rot` and `gateway.days`.
- No full BiblioCommons re-copies while rotating (about 1,000 requests each would never fit). Leftover burst room goes
  to new BiblioCommons libraries, which copy a burst at a time.
- Same `NomadLibrary/1.0` user agent, one runner at a time, no address tricks. `GW_BURST=0` turns the rotation off.
- Readers (Vega, Polaris, Aspen, ...) ask the library's own catalog, not the gateway, and still refresh every 2 days.
`crawl.mjs` runs daily on GitHub Actions and publishes `snap/<slug>.json` to GitHub Pages (branch gh-pages).
No keys, no servers, nothing on a Cloudflare Worker.

## Mirrors: BiblioCommons libraries read through their own catalog (since 11.21.26)
BiblioCommons sits on top of each library's own catalog, and its record ids are `S<n>C<that catalog's record number>`
(Burlington `S232C926086` = Polaris record 926086, Backrooms). `mirrors.json` maps a BiblioCommons slug to a reader id,
catalog link and prefix. The reader copies the library's own catalog (paced 1/s, refreshed every 2 days like any reader),
then `publishMirror` writes the BiblioCommons copy `snap/<slug>.json.gz` with the same ids, so Check at, Place a hold and
saved favorites still go to BiblioCommons. A mirrored slug never uses the gateway and leaves the weekly rotation. Holds:
a catalog whose result list shows none keeps the last count BiblioCommons gave. `mirror-survey.json` is the partial
11.21.26 survey of which BiblioCommons libraries run which catalog underneath (verified = a record number matched).
- **12.2.26: mirrors are the main road for BiblioCommons libraries.** 82 of the 198 copied BiblioCommons libraries are in
  `mirrors.json` (Polaris, Enterprise, Sierra, Evergreen underneath). Found two ways: a survey that opened 2 sample
  records per library on its own catalog (`mirror-survey.json` holds the first 36; the 12.2.26 survey of the other 162
  found 57 more catalogs), and matching record numbers against the reader copies we already held.
- One catalog can fill several BiblioCommons libraries (a consortium). `strip` (Sierra: `"^b"`) removes what the catalog
  puts in front of its record number.
- `"moved": true` = the library changed systems, so its record numbers are new (Collegedale TN, Polaris to Atriuum, 12.30.26). The old id
  stays and is filled from the new catalog; at the first switch discs are matched by barcode, then title and format, for the same 80% proof.
- **A mirror must prove itself the first time** (`publishMirror`): the catalog has to hold at least 80% of the titles
  BiblioCommons listed, under the same record numbers, and be at most 1.6x the size. If not, the old copy stays and
  `status.json` `mirrors.<slug>` says `refused` with the numbers. A new mirror is filled at once from a reader copy that
  already exists.
- Not mirrored yet: member libraries of CCS (Illinois) that BiblioCommons shows scoped to one library (their scoped
  copies side by side made the CCS server answer HTTP 500, so they wait), libraries on Horizon or old Symphony WebCat
  (no reader), and about 60 whose own catalog is not public.
- **12.19.26, the 16 other CCS members stay on their old copies.** The shared copy we hold lists all 108,160 CCS titles in every
  scope and no shelf status. Their own lists are 5,600 to 30,600 titles, so filling them from it would show 78,000 to 103,000
  titles each library does not list as its own. Evanston, Morton Grove and Palatine are different: BiblioCommons itself
  showed the whole shared catalog there.
- **No mirror (12.19.26):** Washington County, OR checks for a browser, which is a no. Beverly Hills' classic search takes neither
  `*` nor a type, so its discs can't be listed.
- Live: bclsnj (Burlington County, Polaris, 31,784 titles vs 28,874 from BiblioCommons, shelf status from "System Availability").

- **Covers (12.18.26 audit of all 2,460 copies):** a mirror's titles keep the cover BiblioCommons gave them
  (`seed/covers/<slug>.json.gz`, 79 libraries, from the 12.1.26 copies), and that cover wins over the catalog's own
  link. Links that load nothing are turned into the short Syndetics form `~isbn~upc~oclc` with the library's client:
  UPCs filed as isbn, switched-off Content Cafe accounts, Encore BibImage thumbnails, Spydus links with spaces.
  Sierra lists that cut a disc's UPC to 10 digits in the isbn slot (Cincinnati, 3,542 titles): a 10-digit number that
  fails the ISBN-10 check is no cover, and the reader reads the whole UPC from the record page's "Standard No."
  (25 records per list page, only titles without a working cover, so a library is repaired over its next refreshes).
- **A worse copy never replaces a better one (12.18.26):** before any copy is published (full copy, top-up, mirror), a
  title that lost its cover keeps the one it had, and a copy with covers on more than 5 points fewer of its titles, or a
  mirror with under 60% of the titles, is not published: the old copy stays and `status.json` "guard" says why. A
  deliberate drop goes through with a line in `guard-accept.json` (`{ "<slug>": "why" }`). Test: `node test/keep-better.mjs`.

## One shared catalog, many libraries (12.19.26)
Libraries of a consortium open the same catalog through their own address: Ohio's 36 profiles list the same 110,700 titles
with the same shelf status, and each was read on its own. That was 61% of every Enterprise page and 35% of every Polaris
page. `twins.json` lists such groups; one member is read and its copy fills the others (their own names, record links and
covers stay). Rules, in `twins.mjs`:
- `twins-hand.json`: the same library or catalog under two unrelated addresses (West Palm Beach's Encore and its classic catalog, Hawaii
  old and new). `twins.mjs` looks inside one address only and adds these groups when it writes `twins.json`.
- `names.json`: names looked up by hand for libraries whose catalog only says "Home Room" or "Home Page".
- Twins must list the same titles **and** agree about the shelf beyond chance. Many catalogs show every library the same
  titles but its own branch's shelf status; those are always read on their own.
- Every member is still read through its own address once every 30 days. If it no longer matches, it leaves the group
  (`solo` in index.json) and is read on its own again.
- Vega gives every member its own address, so its libraries are compared per consortium (`x-nls.na.iiivega.com`, `y-nls.na.iiivega.com`;
  12.21.26: 225 of 455 Vega copies are filled by a neighbour). Same proof: titles and shelf.
- If the member that is read starts failing, the next one takes over. Filled copies say `via` in index.json.
- Find the groups again after new libraries arrive: `node twins.mjs <folder of published copies>`. Test: `test/twins.mjs`.

A reader's plan step (counting formats) that runs out of its slice's time keeps the catalog's answers (`plan-tape.mjs`)
and carries on next slice; it never asks the same question again.

## Capacity (measured 10.11.26 on GitHub-hosted runners; out of date since 11.10.26, see the weekly rotation above)
- The library gateway allows an address about 480 requests, then answers 403 for about 3 minutes, then allows about 480 more (two cycles seen, no 429 or 5xx). Page size is capped at 25 titles whatever `limit` says, so a library costs about titles / 25 + 3 requests (Alameda: 25,393 titles = 1,018 requests).
- A steady 1.1 requests/s (with 2 in flight; slow libraries like New York need 4 so latency does not cap the rate) copied Alameda in 15.5 minutes with no 403 at all, the same speed as bursting and waiting out blocks (1.2/s average). That is the default. The copier still waits out a block with one probe a minute if one happens.
- Throughput is therefore about 95,000 requests a day, roughly 89 average libraries (mean 26,652 titles, 1,069 requests). 100 requested libraries take about a day, 300 about 3 days. Copies refresh every 14 days (a 300 library steady state uses about 22% of capacity).
- Not done on purpose: running several runners at once to get more addresses past the allowance.

## How the copier treats a library's catalog (since 12.3.26)
A library's catalog is a small public server with patrons on it. The copier should be barely noticeable. After a
catalog host wrote in ([issue 74](https://github.com/Chrisgpresents/nomad-library/issues/74): 146 requests in one
minute to one shared catalog, reached through six addresses we paced separately), every request to a library's own
catalog goes through `polite.mjs`:
- **One clock per shared server.** One library address is asked at most once every 5 seconds. Addresses on the same
  server (same parent domain, or the same IP address) together get at most one request every 2 seconds. Before: once a
  second per address, with up to 24 addresses of one server at the same time.
- **Never faster than it answers.** After an answer that took 8 seconds, that address gets at least 8 seconds of quiet.
- **Night work.** A copy we already have is refreshed only during the catalog's night (midnight to 8 a.m.; US and
  Canada count as Eastern). A library a visitor just asked for is copied right away, with every gap doubled by day.
- **robots.txt Crawl-delay is honored** when it asks for more than our own gap, up to 180 seconds.
- **A no addressed to us is obeyed.** Rules in a robots.txt group that names `NomadLibrary` are followed, and
  `Disallow: /` there stops the copier for that catalog. A `Disallow` for `*` is a vendor's default for every bot: it is
  listed in `status.json`, not obeyed. A person's no, or any sign that we are a load on a catalog, always wins.
- **A refusal ends it.** A 429, a 503 with Retry-After, or a 403 from a catalog that had been answering stops every
  address on that server for 6 hours, doubling to 48, then a week, then a month for an address that keeps refusing (longer if Retry-After says so). No retry, no other address,
  no other user agent. The copies already made stay on the site.
- **Trouble is not pushed through.** A server error or a timeout gets one retry 20 seconds later. Three failed requests
  in a row rest that address for an hour, doubling to 48.
- **It says who it is.** Every request carries `NomadLibrary/1.0 (+https://library.nomadovernormal.com/for-libraries)`, a page for
  library staff.
- Rests are saved (`polite.json` on the state branch) and published in `status.json` under `polite`, with the hosts
  whose robots.txt asks for a longer gap or says `Disallow: /`.
- Evergreen catalogs have their own, slower rules (1 search every 2 minutes) and are paused (`hold.json`).

**Run a catalog and want us slower, at other hours, or gone?** Open an issue on
[nomad-library](https://github.com/Chrisgpresents/nomad-library/issues) or set `Crawl-delay` or `Disallow` for
`NomadLibrary` in robots.txt. A 429 also works: the copier stops at the first one.

Knobs (env): `LIB_GAP_SEC` 5, `SERVER_GAP_SEC` 2, `DAY_FACTOR` 2, `REFRESH_ANYTIME=1` (refresh by day too),
`MAX_CRAWL_DELAY_SEC` 180, `REST_REFUSED_HOURS` 6, `REST_TROUBLE_HOURS` 1, `SERVER_PAR` 12. Tests: `node --test test/polite.mjs`.

## Other catalog systems (since 11.1.26)
- `readers/<system>.mjs` (vega, polaris, enterprise, carl, spydus, encore, open, corvina, aspen, koha, and since 12.2.26
  sierra, evergreen, apollo, atriuum, bklyn) follow `readers/README.md`. A wanted entry whose id has a dot
  (`vega.sdpl.na5.iiivega.com`) is copied by its reader through `ctx.fetch`, paced by `polite.mjs` (see "How the copier treats a library's catalog"),
  never through the BiblioCommons gateway. The wanted list carries the visitor's catalog link (4th field); it is kept in
  the state and in index.json for refreshes. Manual runs: `ONLY_URLS="id|url,..." node crawl.mjs --only id,...`.
- Reader copies go first in each 15 minute slice and refresh every 2 days (READER_STALE_DAYS). The schedule runs every
  15 minutes so a new request is copied soon; an idle run exits in seconds.
- Every row of a reader copy gets IMDb's genres (site `ix/genres.json`); snap files also carry `rec` (record link
  template, `{id}`) and `sys`.
- Measured 11.1.26: Vega 1,000 titles per request (Jefferson County 42k titles in 51 requests, 91 s; Vega stops at
  result 10,000, so big formats are split into year ranges; title order pages without repeats). Polaris 100 per
  request (53 to ~720 requests). Enterprise 100 per request plus one availability call per page. LS2 PAC 50 per request.
- Koha (`readers/koha.mjs`, 11.25.26): the public REST API (`/api/v1/public/items`, 1,000 items a request with the title
  embedded), not the search pages, which many Koha hosts gate. Needs RESTPublicAPI on; see `readers/koha.md`.
- Aspen Discovery (`readers/aspen.mjs`): `GET {base}/API/SearchAPI?method=search` with `lookfor=*:*`, `searchSource=local`,
  `sort=title` and one `filter[]=format:"…"` task per disc or game facet (Blu-ray tasks run first, because one grouped
  work id is shared by every format and the copier keeps the first). Page size asked is 50; the reader then uses the
  size the catalog reports, up to 50. Hosts tried on 11.20.26 answered Cloudflare 403 or an Anubis HTML wall (see
  `readers/aspen.md`). That is a hard failure. The reader does not solve the challenge. A catalog that returns JSON is
  copied. `available_at` is not in the default search fields, so avail stays unknown unless a record happens to include it.

## Copier capacity and retries (12.2.26)
- `READER_POOL: 40` (24 until 12.3.26) with an 11 GB heap: libraries read side by side, one library per catalog host at
  a time. Since 12.3.26 the pace is the polite one below, no longer once a second per host. Before this the copier read 6 at a time, finished about 2 libraries per 15 minutes
  and 2 day refreshes took 4 to 8 days. First slice after: 19 libraries and 9,085 pages in 17.6 minutes.
- A reader's plan step (counting formats, Vega year ranges) keeps to the slice's time budget too (12.18.26): a Vega
  catalog asking 180 s between requests held a slice for 50 minutes and nothing was published. A plan cut short
  carries on next slice from the answers it already has (12.19.26).
- Each 15 minute slice starts with `git pull`, so a reader fix or a new mirror is used without restarting the run.
- `retry.json` (`{ "<system>": "<date>" }`): libraries of that system that failed before the date start over. A library id works
  as a key too, and is the better choice: a system key also switches off the "far below the previous copy" check for it. A stuck
  library is tried once more every 7 days, one that refuses us (403, 405, a bot wall) every 30 days (12.19.26).
- A slice that dies leaves its last lines in the `state` branch (`last-crash.log`).
- Walls we do not work around: Aspen (Cloudflare or Anubis on 56 of 60 hosts tried), 219 Enterprise hosts behind
  Cloudflare, 97 Spydus hosts behind an AWS WAF captcha. Queens Public Library's reader is parked: robots.txt disallows
  the search path it needs.
