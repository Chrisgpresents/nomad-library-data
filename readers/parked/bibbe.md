# bibbe (Flemish public libraries, https://<town>.bibliotheek.be)

Feasibility: NO (12.2.26). Every page of the platform sits behind a Cloudflare managed challenge (a bot wall).
Per the reader rules the probe stopped there: no reader or test was built, and nothing tried to get past the wall.

## What answered

Plain HTTPS GET with the copier's own User-Agent (`NomadLibrary/1.0 (+https://library.nomadovernormal.com)`), from
curl and from Node 22 `fetch`, at most 1 request a second, 13 requests in all:

| URL | Status | Answer |
|---|---|---|
| https://gent.bibliotheek.be/ | 403 | `cf-mitigated: challenge`, `server: cloudflare`, 5,514 bytes of HTML, title "Just a moment...", body "Enable JavaScript and cookies to continue" plus `window._cf_chl_opt` (Cloudflare challenge script from challenges.cloudflare.com) |
| https://antwerpen.bibliotheek.be/ | 403 | same challenge page |
| https://kortrijk.bibliotheek.be/catalogus | 403 | same challenge page |
| https://zottegem.bibliotheek.be/ | 403 | same challenge page |
| https://genk.bibliotheek.be/ | 403 | same challenge page |
| https://oostende.bibliotheek.be/catalogus?q=dvd | 403 | same challenge page |
| https://aalst.bibliotheek.be/ | 403 | same challenge page |
| https://brasschaat.bibliotheek.be/ | 403 | same challenge page |
| https://bibliotheek.be/ | 403 | same challenge page |
| https://gent.bibliotheek.be/robots.txt, https://leuven.bibliotheek.be/robots.txt | 200 | text/plain (still marked `cf-mitigated: challenge`) |

The challenge covers the home page, the catalog page and the shared bibliotheek.be host alike, so the catalog's own
page source, scripts, and search/facet endpoints couldn't be seen. Endpoints, format filter ("materiaaltype"),
page size, caps, covers and availability are therefore unknown, and so are the per-library counts.

## robots.txt

Cloudflare-managed. `User-agent: * / Content-Signal: search=yes,ai-train=yes,use=reference / Allow: /`, and
`Disallow: /` only for Perplexity-User and FireCrawl. It allows the paths, but the challenge refuses non-browser
clients anyway. Note: the FireCrawl block means the local Firecrawl must not be used for this site either.

## What it would take (not done)

- A data route that skips the Cloudflare challenge and that the libraries offer for reuse. Possible candidates are
  an open data or API offer from Cultuurconnect (the Flemish body that runs the platform), or an SRU/OAI feed.
  Ask the operator. Don't work around the wall from the copier.
- If such a route turns up, the id rule asked for stays the right one: `bibbe.<host>` (lowercase) for any
  `<town>.bibliotheek.be` link, and null for `bibliotheek.be`, `www.bibliotheek.be` and other hosts.
