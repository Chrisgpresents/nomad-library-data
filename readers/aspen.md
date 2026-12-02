# Aspen Discovery reader (`aspen.mjs`)

Feasibility: YES when `GET /API/SearchAPI?method=search` returns JSON, and (12.01.26) YES in principle for hosts whose public `Search/Results` pages answer, because the reader now falls back to those pages and their `view=rss` view when the API answers 403. NO when Cloudflare or Anubis challenges the pages too. The reader does not solve those challenges. A walled host fails the copy. The copier then stops promising that library's shelf, and Check at still searches the catalog in the visitor's browser.

Tested with `node --test test/aspen.mjs` (canned JSON and RSS, no network) and `node readers/try-aspen.mjs <url>`.

## How it works
`GET {base}/API/SearchAPI?method=search&lookfor=*:*&searchIndex=Keyword&searchSource=local&pageSize=50&page=1&sort=title`

- `lookfor` cannot be empty (`initBasicSearch` rejects it). `*:*` is Aspen's match-all. If that answer is a parse error or has no hits and no facets, the reader tries `lookfor=*` once.
- `searchSource=local` is the same scope as the site's Check at link.
- `sort=title` is one of Aspen's built-in sorts, so pages do not drift with relevancy.
- Format tasks come from `facetSet.format` (or a scoped `format_*` field, not `format_category`). The filter is the one Aspen itself renders: `filter[]=format:"Blu-ray"`. Facet lists may be a JSON object keyed by value. A leading `12#` scope prefix is stripped.
- Labels: video game / PlayStation / Xbox / Nintendo / Switch / Wii first, then Blu-ray / 4K / UHD, then DVD. "Blu-ray + DVD" counts as Blu-ray. Anything else is skipped.
- If the format facet names no discs, `format_category` values that look like movies or games are used and each row is classified from its own `format`.
- Page size asked is 50. `plan()` then uses `paging.itemsPerPage` when the catalog reports a smaller size. Deep paging past Solr's window was not measured, because no live host returned JSON.
- Record link: `{base}/GroupedWork/{id}`. Cover: `{base}/bookcover.php?id={id}&size=medium&type=grouped_work`.
- The id is the grouped-work id, shared by Blu-ray and DVD of the same film. Tasks are ordered Blu-ray, then DVD, then games, and each task has its own key, so the copier keeps the Blu-ray row. Ids that are not `[A-Za-z0-9._-]` are dropped (the record link would break).
- Title: `title_short`, else `title_display`. Bracketed `[videorecording]` and a ` / director` tail are removed. A ` : ` split fills the subtitle when `subtitle_display` is empty.
- Year: latest plausible year in `publishDateSort` or `publishDate`. Subjects: `topic_facet`, else `subject_facet`, up to 8.
- Availability: `avail` is 1 only when `available_at` is non-empty. The default grouped-work field list does not include `available_at`, so copies are usually unknown and the snap is marked `na`. Holds: `total_holds` when it is a number.
- Library id: `aspen.<host>` with `www.` removed. `aspendiscovery.org`, `help.`, `community.` and `dev.` are the vendor's sites and are not libraries. This matches `readerId` in nomad-library `public/catalog.js`.
- `libraryName` reads the homepage `<title>` and keeps the part that says "library".

## Page mode (fallback when `/API/` is refused)

Some Aspen libraries allowlist who may call the API. The API answers 403 `API requests from <address> are forbidden`
(Aspen's own message, not a bot challenge). For those hosts the reader re-plans and pages through the ordinary search
pages:

`GET {base}/Search/Results?lookfor=*:*&searchIndex=Keyword&searchSource=local&sort=title&page=N&view=rss&filter[]=format:"<label>"`

- The fallback is entered only for an HTTP 403 on the API. A 429 stays a retryable failure, as before; a challenge is
  permanent.
- `sort=title` is sent, like the API path: a match-all query otherwise pages by relevance score, which can repeat and
  skip titles between requests.
- Format labels are always the union of what the catalog renders in `filter[]=format:"..."` and the per-record
  format badges on the result rows (the archived markup is `<a class="btn ... btn-wrap" href="/Record/439212"
  aria-label="View DVD">DVD</a>`) with the fixed list: catalog spellings first, then `Blu-ray`, `Blu-Ray`, `DVD`,
  `Video Game`, deduplicated by label. The catalog's exact spelling is sent back in `filter[]`, never a normalised
  one; `kind()` only decides b/d/g. A label Aspen does not recognise returns an empty page, so the extra fixed
  labels cost one probe each and the empty pages drop the wrong ones. The union matters because a match-all page
  can name only one format: measured on wwpl.oslri.net, `filter[]=format:"Blu-Ray"` returns 5,748 results and
  `filter[]=format:"Blu-ray"` returns 0, so both casings are sent and only the host's own spelling answers.
- A label whose first filtered RSS page has no items is dropped and logged through `ctx.log`.
- **Paging does not use counts.** The RSS channel `<description>` total is not a reliable filtered total (see FACT 2),
  so `plan()` sets every page-mode task to `pages = RSS_MAX_PAGES` (400) and `page()` walks page N until a page is
  empty or a page adds no new grouped-work ids, then returns `[]` for the rest without making a request. It logs when
  an empty page or a repeated page ends a task. A repeat at page 2 (the first page after the start) is different:
  `page()` throws a plain, retryable Error, because a page-1 repeat means paging is broken and a 20-title copy is
  worse than no copy. Repeats after page 2 still end the task. Titles still arriving at the 400-page cap are a
  permanent failure instead: the copy would be cut off, so no rows are returned, the copier drops the state, and the
  next run re-plans (the probe run is what raises the cap). A saved plan whose `pages` no longer match
  `RSS_MAX_PAGES` is rejected the same way, before any fetch, so a copy paused under an older cap can never resume
  and publish a truncated shelf. The cap is the only limit on depth.
- `view=rss` is server-rendered XML with one `<item>` per grouped work: `<title>`, `<link>` to `/GroupedWork/<id>`,
  `<author>`, `<pubDate>` (disc year), and a `<description>` holding `bookcover.php?id=<id>&size=medium&type=grouped_work`.
- `page()` maps each item exactly like the API path: id from `/GroupedWork/<id>`, title/subtitle split on ` : `,
  `disc` from `pubDate`, cover `{base}/bookcover.php?id=<id>&size=medium&type=grouped_work`, `f` from the task,
  `plat` from the task label for games. Tasks are ordered Blu-ray, DVD, games, so the shared grouped-work id keeps the
  Blu-ray row.
- **Availability is unknown.** RSS carries no shelf status, so `avail` is always 0. Because no row has `avail: 1`, the
  copier writes `"na":1` into the copy (once it has more than 50 rows) and the site says the shelf status is not
  reported, instead of showing everything as checked out. `holds` and `subj` are empty.
- `searchSource=local` keeps the query on the host whose subdomain was asked. For OSLRI that host serves the statewide
  catalog, not one member's shelf (FACT 3).

### Ocean State Libraries (Rhode Island), measured 12.01.26

About 48 member libraries answer on `https://<library>.oslri.net`, plus `catalog.oslri.net`.

- **FACT 1: the format filter narrows content.** The ordinary page
  `/Search/Results?lookfor=*:*&...&filter[]=format:"DVD"` starts with films at West Warwick, e.g. "A" (Facets Video,
  2006, 日本語, DVD) and "… And justice for all" (Columbia TriStar, DVD). `format:"DVD"` is honoured.
- **FACT 2: counts are not trustworthy.** The unfiltered RSS channel said 53,890; the DVD-filtered one said 50,898;
  an earlier `format_category:"Movies"` filter still reported 53,890 while its items were all movies. Whatever the
  right number is, the channel description is not a reliable filtered total, so no page count or guard is built on it.
  The reader now pages until empty.
- **FACT 3: a member host is the consortium.** Records on wwpl.oslri.net include "Available from another library"
  copies and items West Warwick does not own. One copy of a member host is the whole Ocean State Libraries
  collection, not that library's shelf. A per-library-only copy would need an ownership/availability filter; none has
  been found. There is no mirror or alias mechanism here.
- **One shared copy id.** Every `oslri.net` host, member subdomain or chooser, maps to
  `{ id: "aspen.catalog.oslri.net", host, base: "https://" + host }`. The member URL is kept on the library so
  "Check at" still points at the library the visitor used; the copy itself is shared. The site's `readerId` maps
  every `oslri.net` host to that same id. Whether one shared copy or 48 ids is published is the repo owner's
  scheduling call.

Live attempts from this machine (mobile IPv6 egress; IPv4 also tried):

| Request | Answer |
|---|---|
| `/API/SearchAPI?...` on wwpl, Chrome UA | HTTP 403, `<h1>Forbidden</h1><p><strong>API requests from <address> are forbidden.</strong></p>` (Aspen's API allow list) |
| `/Search/Results?...&view=rss` after an idle window, 06:11:17 UTC | HTTP 429, `Retry-After: 29`, "Please try again \| Library access" |
| the same after a 25-minute idle window, 06:37 UTC | HTTP 429, `Retry-After: 21`, the same page |
| `/Search/Results?...&filter[]=format:"DVD"`, ordinary page | HTTP 429, `Retry-After: 21`, the same page |
| `/robots.txt` | HTTP 200, `User-agent: * / Allow: /` (AI-training bots are disallowed) |

**No live copy has been produced.** The copier run stopped on `HTTP 403 from wwpl.oslri.net`; the earlier count
probes stopped on 429, and a GitHub-hosted runner got the same refusal (below). The first successful copy is the
thing that settles label spelling, page size, deep paging, and real cost.

The strongest measurement so far is the copier's own client:

```
ONLY_URLS="aspen.catalog.oslri.net|https://wwpl.oslri.net/" node crawl.mjs --out C:/source/oslri-try --state C:/source/oslri-try/state --only aspen.catalog.oslri.net --budget-min 40 --dry
```

```
wwpl.oslri.net: search API refused, reading the public search pages instead
::error::aspen.catalog.oslri.net failed (attempt 1): HTTP 403 from wwpl.oslri.net
summary: 0 copied, 1 failed, queue finished, 0 pages in 0.0 min, 0 retries, 0 x 429, 0 x 403, 0 x 5xx, 0 timeouts
```

Exit code 6 after about one second. Nothing was copied and no state file was written, because the 403 is permanent, so
the library fails at once. `--dry` also suppresses `status.json` and `index.json`.

The API is refused by Aspen's own rule, and the very first public `Search/Results` request is refused too, before any
body is read. Page mode therefore cannot be exercised from an ordinary host; the earlier 429 readings were the same
block easing off between probes, not a rate limit to wait out.

**The GitHub Actions runner was tested once, on 12.01.26, and got no further.** A push to the owner's repo was denied
(`Permission to Chrisgpresents/nomad-library-data.git denied to daxtron2`, HTTP 403, pull only). With permission to
fork, the probe branch `probe/oslri` (1079604) was pushed once to `https://github.com/daxtron2/nomad-library-data`,
and the workflow ran there, not in the owner's repo. Run 46595856687's job failed in 7 seconds (9 from create to
finish), and its artifact says:

```
STAGE A: node readers/try-aspen.mjs https://wwpl.oslri.net/
STAGE A out: wwpl.oslri.net: search API refused, reading the public search pages instead
STAGE A err: permanent: aspen catalog answered with a bot wall
STAGE A: exit 1; output says permanent: true
RESULT: blocked
```

The artifact is a single `probe-out/log.txt`, 11 lines, all of it stage output from this one attempt. Neither the
artifact nor the run log records an HTTP status, a response header (`Retry-After`, `Server`, `cf-ray` or any other)
or any part of a response body for the API request or for the first `Search/Results` request. Both labels come from
the reader code, not from the log: `search API refused` is printed only when `refused()` sees a 403 on the API, and
`aspen catalog answered with a bot wall` comes from `getJson`/`getText` on a 401 or 403 or on a body matching the
Cloudflare/Anubis patterns in `WALL`, and from `checkSearchPage` on a 200 page carrying that text. What the catalog
sent the runner was never written down.

Stages B, C and D never ran, by design: the probe stops at the first refusal. Page size, whether `page=` and
`pageSize=100` are honoured, paging depth and per-format counts stay unmeasured, so the cap stays 400 with its
fail-closed throw, and the page-2 repeat error stays retryable because paging is still untested. An address other
than the home connection did not get through either, so the last untested path is closed. The reader stays dormant,
and nothing was copied or requested from anywhere.

Archived OSLRI pages (Wayback, 2024-2025) confirm the shape the code expects:

- `barringtonlibrary.oslri.net/Search/Results?...` says `Showing 1 - 20 of 274`, so the web result page size is 20.
- Its format facet values include `DVD`, `Book`, `eBook`, `eComic`, `Kit`, `Music on CD`, `Graphic Novel`,
  `Board Book`, `Book on CD`, `eAudiobook`, `Playaway`; `format_category` includes `Movies`.
- `catalog.oslri.net/Author/Home?...&view=rss` returns the exact item shape above, with
  `<link>https://catalog.oslri.net/GroupedWork/3d3b7b99-...-eng</link>`, `<pubDate>01 Jan 1968 00:00:00 GMT</pubDate>`
  and `bookcover.php?id=<uuid>-eng&size=medium&type=grouped_work`.

### Cost

Pages until empty, with a cap of 400 per task. That is the only cost rule the reader commits to. It makes one RSS
request per page actually walked, plus the plan probes (1 match-all HTML page, 1 RSS page 1 per candidate label) and a
second fetch of page 1 by the copier. At the archived 20 items per page that is about 50 requests per 1,000 titles
at 1 request/second. No live copy exists and `page=` has never been seen working; the reported DVD total (50,898)
would need about 2,545 pages, so the copy would hit the cap and fail permanently rather than publish a truncated
shelf.

Not measured: whether `view=rss` honours `page=`, whether `sort=title` is accepted in RSS, the actual page size, how
deep paging goes before Solr stops, and per-library title counts.

## When the catalog says no
`ctx.fetch` already treats HTTP 403 as permanent. Two different refusals show up:

- Cloudflare or Anubis. Anubis can be HTTP 200 HTML ("Making sure you're not a bot!"). If the body is not JSON and looks like that wall, the reader throws `aspen catalog answered with a bot wall` with `permanent: true`. It does not run the proof of work and it does not use a browser.
- Aspen's own API allow list. HTTP 403 HTML that says API requests from this address are forbidden. The reader throws `aspen catalog refused this address` and does not repeat the address.

## Measured 11.20.26 (Chrome user agent, no challenge solving, one request except where noted)
| Host | Answer |
|---|---|
| roxbury.aspendiscovery.org | HTTP 403, title "Attention Required! \| Cloudflare" |
| denville.aspendiscovery.org | HTTP 403, same Cloudflare challenge page |
| catalog.faylib.org | HTTP 403, same Cloudflare challenge page |
| mckinney.aspendiscovery.org | HTTP 403, same Cloudflare challenge page |
| opac.marmot.org | HTTP 403, title "Just a moment..." |
| boulder.marmot.org | HTTP 403, title "Just a moment..." |
| broomfield.marmot.org | HTTP 403, title "Just a moment..." |
| arlington.minlib.net | HTTP 403, same Cloudflare challenge page |
| americanfork.aspendiscovery.org | Cloudflare challenge page |
| grafton.cwmars.org | Cloudflare challenge page ("Just a moment...") |
| aspen.greenvillelibrary.org | HTTP 403, Aspen itself: API requests from this address are forbidden |
| srl.modiscovery.org | HTTP 403, same API allow-list page |
| catalog.library.nashville.org | HTTP 301 to catalog.library.nashville.gov |
| catalog.library.nashville.gov | HTTP 200 HTML, title "Making sure you're not a bot!", Anubis v1.27.0 |
| nl.catalog.lionlibraries.org | HTTP 500, empty body |

No format counts, page timings, or cover checks from a live catalog. Those are covered by the canned fixture in `test/aspen.mjs` (object facet list, grouped-work row, bot-wall HTML). A catalog that returns the Search API JSON can be copied with `node readers/try-aspen.mjs <url>`.
