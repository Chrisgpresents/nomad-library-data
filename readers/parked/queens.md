# queens (Queens Public Library, www.queenslibrary.org)

Feasibility: YES, slowly (12.2.26). Plain GETs answer 200 HTML with no challenge (an F5 cookie is set but not
required). No JSON search exists, the list pages are fixed at 12 records, and the list has no availability.
NOTE: `www.queenslibrary.org/robots.txt` says `Disallow: /search/` for all user agents. The reader only uses
`/search/...` (the same calls the page's own "Load More" button makes). Decide whether that is acceptable before
turning it on.

- How the site gets its data: the catalog search is QPL's own Drupal site (module `qbpl_solr`) over a SirsiDynix Solr
  index. `/search/book?searchField=...&category=book&searchFilter=...` is server-rendered; its "Load More" button
  (`/modules/custom/qbpl_solr/js/searchBlock.js`) fetches `/search/call?...&pageParam=<p>`, an HTML fragment of the
  next 12 cards. Each card holds its record as JSON in a script:
  `arrJsonData_chamo['<bib id>'] = '{&quot;id&quot;:...}'` (HTML-escaped inside a JS string: decode JS escapes, then
  entities, then JSON). Facet links add ` FORMAT_facet:<CODE>` to `searchFilter`; sort links add
  `&solrsort=TITLE_min_ssort ASC`.
- Endpoints:
  - count: `GET /search/book?searchField=*&category=book&searchFilter= FORMAT_facet:<CODE>` -> `facetsTotal = 'N'` in
    the page (the page's facet list must name the code, else the filter matched nothing and the total is the whole
    catalog, 1,342,120).
  - list: `GET /search/call?searchField=*&category=book&searchFilter= FORMAT_facet:<CODE>&pageParam=<n-1>&solrsort=TITLE_min_ssort ASC`.
    pageParam 0 answers the whole search page (12 cards); pageParam p >= 1 answers a fragment with
    `prTotalNum<p>" value="<cards>"`.
- Format detection: FORMAT_facet codes BLURAY (task b), DVD (task d), MOVIE (task dm: more DVDs plus a few VCDs and
  odd items) and VIDEO_GAME (task g). Only one FORMAT_facet filter applies (a second one replaces the first), so codes
  are read one by one. Inside a task each card's format comes from the tag in its title: `[Blu-ray]`/4K/UHD -> b,
  `[video game PS5]` -> g with the platform, `[DVD]` -> d (some BLURAY records are tagged `[DVD]`), `[VCD]`/VHS/CD-ROM
  -> skipped. A card with no tag is kept only if its formatType or call number names DVD/Blu-ray/video game (VIDEO_GAME
  holds old CD-ROM software with formatType "eResource", MOVIE holds a "Collection Item" book: skipped).
- Page size: 12, fixed (`rows`, `limit`, `pageSize` are ignored). No cap: pageParam 4529 answers the last 3 DVDs
  (cards 54,349-54,351). No splitting needed. Title sort keeps pages stable; ties fall back to Solr's index order.
- id: the bib number (`1056804`). Record link: `https://www.queenslibrary.org/dvd/record/{id}`: the site answers any
  `/<word>/<slug>/<id>` record path for any format (checked: a Blu-ray and a game id under /dvd/ show the record).
- Rows: title = text before the format tag (before " / " for a parallel title, before ". Season/The complete/Volume..."
  for TV), sub = the rest. disc = `publicationData.date` or the year in `publicationData.publication`. subj = "foreign
  films" when `language` is not English (the list has no subjects). avail 0 and holds 0: availability is one more
  request per title (`/bib-details/<id>/available`), not in the list. Covers: the site loads Syndetics covers one
  request per title (`/bib-parameters/syndetics/...`); the reader gives the Amazon image when the card's
  `ebsco_type` is "isbn", else "" (title card).
- Some titles are cut short in QPL's own data ("Heaven knows what h [DVD]").

Measured 12.2.26 (plan + pages b 1/574, d 2265/4530, dm 120/200, g 1/101/252; 1 request a second):

| Task | FORMAT_facet | records | pages | sample rows kept |
|---|---|---|---|---|
| b | BLURAY | 6,885 | 574 | 12/12 page 1 (one tagged [DVD] -> d), 7/7 last page |
| d | DVD | 54,351 | 4,530 | 12/12 middle, 3/3 last |
| dm | MOVIE | 2,390 | 200 | 11/12 (1 non-disc skipped) |
| g | VIDEO_GAME | 3,013 | 252 | 9/12 page 1 (3 CD-ROMs skipped), 1/1 last |

Full copy: 5,560 requests (4 plan + 5,556 pages), ~45 KB and 0.7-1.4 s each (1.0-1.2 s average). At the copier's
1 request a second that is at least ~1.6 hours per copy (the copier pauses and resumes across runs). Availability
no, holds no, subjects no, covers partly (Amazon by ISBN).

Parked 12.2.26: it works, but queenslibrary.org/robots.txt says Disallow: /search/, the only path this reader uses. Waiting on Chris.
