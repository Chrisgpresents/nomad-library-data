# apollo (Apollo by Biblionix)

Feasibility: YES for 11 of the 12 test libraries (12.2.26), with one hard limit: the server needs ~7 ms per matching
title and answers a whole search at once, so a search over ~6,000 titles passes the copier's 60 s request timeout.
Big media are cut into call-number prefixes. A big medium with no call numbers (Victoria TX) cannot be cut: plan()
stops with a permanent error instead of sending a request that would time out four times.

No keys, no login, no bot wall. Plain GET/POST like the catalog's own page.

## Endpoints (what the catalog's JavaScript calls)
- `GET {base}/catalog/` (HTML, ~350 KB): the advanced-search menus hold the library's **medium** list
  (`<select id="advanced_type_medium_1">`), material types (`advanced_type_mattype_1`), shelf locations, and the cover
  URL template (`id="image_url_template"`). One request per plan.
- `GET {base}/catalog/ajax_backend/search_setup.xml.pl?search=<command>` -> `<root search_id="N"/>` (fast).
- `POST {base}/catalog/ajax_backend/perform_search.xml.pl` JSON `{"search_id":N,"catalog_version":"…","max_results":100000}`
  -> XML: `<result matches=…>` then one `<s>` per title **per shelf location** (b = record id, t = title, l = leading
  article, m/mr = medium name/ids, c = call number, cp = year, sl = location, mt = material type, e = e-resource
  provider), each with `<ol id="0" t="copies"><br in="copies in">` and per-copy `<h available="1|0">`.
  Default cap is 1,500 results; `max_results` lifts it. There is no offset: the answer is always the whole list.
- `biblios_only:true` returns just ids, fast, but only for keyword/subject terms (empty for medium/mattype; it also
  needs any `catalog_version`). Used only to size the collection: `keyword:dvd` + `keyword:blu-ray`.
- `GET {base}/catalog/ajax_backend/search_status.xml.pl?search_id=N`: progress (total_records/done_records), only
  while a perform runs. Not used.
- `GET {base}/catalog/ajax_backend/library_info.xml.pl` -> `<root name="Killeen Public Library" …>` (libraryName).
- Record link: `{base}/catalog/?search_biblio={id}` (the page runs search `biblio:<id>`, one result). Checked: 200,
  and the page script reads `search_biblio`. Libraries on their own domain (Georgetown -> catalog.georgetowntexas.gov,
  Rosenberg -> catalog.rosenberg-library.org) redirect `/catalog/?search_biblio=…` with the query kept; their
  ajax_backend still answers on `<name>.biblionix.com`, so the reader works through the biblionix.com link.

## Command language (search_setup `search=`)
`medium:<id>`, `mattype:<id>`, `shelflocation:<id>`, `call:<prefix>` (call number starts with, case-insensitive,
`_` = space), `after:YYYY-MM-DD` (added after), `keyword:`, `title:` (first words, not letters), `biblio:<id>`.
`a & b`, `a | b`; three or more OR terms need nesting `(a | (b | c))` (a flat list parses to nothing). The server
cuts a command at ~255 characters (the reader keeps them under 240). A plain trailing space before ` | ` is trimmed
(`call:DVD ` would turn into `call:DVD`), so prefixes are sent with `_`. No NOT operator (`!`, `-`, `NOT` all fail).
Slow terms: `language:` (~30 s), `before:` (~37 s, and wrong), `titlecontains:` (~30 s), `keyword:x*` (~48 s).

## Format detection
- Per library from the medium names: Blu-ray (`blu`, `4k`, `uhd`) -> b; DVD/video/videorecording/movie/film/TV -> d;
  video game / VG / Switch / PS4 / Xbox / Wii -> g. Names like "game", "Multi-Media", "A/V Combo" are searched but
  each row must show evidence. Skipped: audio, book, controller, console, equipment, VHS, streaming/e-video
  (Kanopy, Hoopla), board games, kits, Libby/CloudLibrary, `rda:` carrier types (they overlap the real media).
- Material types named "Video Game(s)" are searched too (games filed only by type); rows whose medium says board
  game, book, controller… are dropped (Rosenberg files dominoes under type "VG — Video Games").
- Row level: a DVD-medium row is a Blu-ray when the call number starts with BLU / JBLU / AV-BLURAY, or the call
  number, medium or title says Blu-ray / 4K / UHD, or the material type says Blu-ray without "DVD/". "BLU" as a cutter
  ("JVID BLU" = Blue chicken) stays DVD.
- Rows: merged per record id (one `<s>` per shelf location); on the shelf when any copy is in. On-order titles (no
  copy yet) and e-resources are dropped.

## Paging
- One page = one search command, stored in `task.cells` (plan is saved, so pages are idempotent and order-free).
- Small collection (`keyword:dvd` + `keyword:blu-ray` <= 3,000 titles): all media of a format in one or a few OR
  commands (Killeen: one 2,506-title page).
- Bigger: one sample search per group of media, `(media) & after:<2 years ago>`, gives each medium's share and its
  call numbers. Estimate = 1.6 x keyword count x share. Media under 2,500 are grouped; bigger ones are cut by call
  prefix: at each level every character A-Z 0-9 space - . / plus any seen gets a term, the busy ones go one level
  deeper, the rest are packed into OR commands (mostly empty answers, 0.2-0.5 s). So every call number made of those
  characters is covered, not only those seen in the sample. Siloam Springs DVD: 12 pages returned 4,630 rows for a
  medium of 4,632 titles.
- A big medium with >10 % empty call numbers in the sample: one request if the raw estimate is <= 6,000 (Sims 4,377
  titles = 33 s), else a permanent error.
- Plan cost: 1 page + 4 small requests + 2 per sample group (sample 2-10 s each). `count` is 0 (unknown) because
  only a full search can count a medium.

## Quirks
- Titles carry soft hyphens (U+00AD) and entities: stripped. Leading article in `l` ("The"). Parts joined with " — ".
  Statements of responsibility sometimes sit in the title after ":" ("a Warner Bros. Pictures presentation…"):
  dropped as a subtitle.
- Cover: `https://<name>-images.biblionix.com/covers/<id>.jpg` for every record (what the catalog shows); a record
  without a cover returns a 155-byte placeholder JPEG, not a 404.
- No holds count or subjects in the result list (holds 0, subj "").
- Availability is a snapshot; it looks high (88-97 % of titles have a copy in) at most of these libraries.
- `catalog_version` must be present for biblios_only; any value works.
- Estimates over-split some media (Rowlett Blu-ray, 834 titles, became 24 mostly empty pages): wasted requests are
  cheap; an under-estimate would cost a timeout, so the bias is deliberate.

## Measured 12.2.26 (1 request/s; plan + first/middle/last pages, not full copies)
Seconds per request: setup and empty searches 0.1-0.5 s; perform ~6.5-8 ms per matching title (2,615 titles = 23.7 s).

| Library | b | d | g | Pages (b/d/g) | Requests full copy (plan + 2/page) | Slowest page | Covers / avail |
|---|---|---|---|---|---|---|---|
| killeen | in DVD medium | 2,506 | none (type "Game" is not video games) | 0/1/0 | ~8 | 22 s | yes / yes |
| siloamsprings | 204 | 4,632 | 30 | 1/12/1 | ~35 | 12.5 s | yes / yes |
| pflugerville (39 genre media) | >= 280 (page 1 of 2) | >= 4,182 (2 of 4 pages) | 409 | 2/4/1 | ~27 (plan 49 s) | 23.7 s | yes / yes |
| brownsville | >= 2,290 (pages 13 + 34) | 9,217 | 490 | 34/26/1 | ~129 | 17.7 s | yes / yes |
| rowlett | 834 | 10,590 | none | 24/22/0 | ~99 | 17.4 s | yes / yes |
| monrovia (Blu-rays in "videorecording") | 181 | 2,231 | 234 | 0/1/1 | ~9 | 21.6 s | yes / yes |
| kyle | 155 | est. ~3,700 | none | 1/12/0 | ~33 | 2 s seen | yes / yes |
| anacortes | 393 | est. ~7,500 | 232 | 1/14/1 | ~39 | 4 s seen | yes / yes |
| sims | 90 (in DVD) | 4,287 | 75 | 0/2/1 | ~13 | 33 s | yes / yes |
| rosenberg (own domain, biblionix link works) | in DVD | est. ~7,100 | ~380 | 0/18/1 | ~45 | 6.5 s seen | yes / yes |
| georgetown (own domain, biblionix link works) | | | | 0/14/1 | ~37 | plan only | yes / yes |
| victoria | | 13,434 in one medium, no call numbers | | | FAILS: permanent error | 103 s for that one search | |

Not measured: full copies (by request). "est." = the plan's keyword-based estimate (runs high); ">=" = rows from the pages fetched.
