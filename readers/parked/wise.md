# wise (OCLC Wise: https://<name>.wise.oclc.org, https://<name>.hostedwise.nl)

Feasibility: **NO** (12.2.26). Every test host is walled, so no endpoint could be read. The OCLC Wise catalog
needs either a browser that passes a Cloudflare check or an API key that OCLC issues. Per the rules the probe
stopped at each wall. It made no retries with another User-Agent, ran no headless browser, used no key and did no
challenge solving.

`readers/wise.mjs` is a stub. It gives these links a stable id, and its `plan()`/`page()` throw a permanent error
that names the wall, so a wanted Wise library fails with a clear reason. It makes no requests at all.
Test: `node --test test/wise.mjs`.

## What answered

Plain HTTPS GET (curl) with the copier's User-Agent `NomadLibrary/1.0 (+https://library.nomadovernormal.com)`,
spaced at least 1 s apart, never in parallel. 32 requests in all.

| URL | Status | Answer |
|---|---|---|
| https://bcfl.wise.oclc.org/ | 403 | `server: cloudflare`, title "Attention Required! \| Cloudflare", "Sorry, you have been blocked. You are unable to access wise.oclc.org" (a WAF block, not a challenge) |
| https://greensboro-nc.wise.oclc.org/ and /robots.txt | 403 | same block page |
| https://khcpl.wise.oclc.org/ and /robots.txt | 403 | same block page |
| https://bibliotheek.wise.oclc.org/ and /robots.txt | 403 | same block page |
| https://rotterdam.hostedwise.nl/ | 200 | 1.3 KB stub: `<meta http-equiv="Refresh" content="0;url=/cgi-bin/bx.pl">`, "Bibliotheek Rotterdam - Catalogus" |
| https://rotterdam.hostedwise.nl/cgi-bin/bx.pl | 403 | `cf-mitigated: challenge`, "Just a moment...", "Enable JavaScript and cookies to continue" (Cloudflare managed challenge) |
| https://webcat.hostedwise.nl/ | 200 | refresh to `/cgi-bin/bx.pl?vestnr=0001`, "Bisc - Catalogus" |
| https://webcat.hostedwise.nl/cgi-bin/bx.pl?vestnr=0001 | 403 | same Cloudflare challenge |
| https://fers.hostedwise.nl/ | 200 | link list: `bx.pl?var=portal`, `bx.pl?vestnr=8422;var=dgc;dgc=sen\|mlp\|jeu;event=dgctop` |
| https://fers.hostedwise.nl/cgi-bin/bx.pl?var=portal | 403 | same Cloudflare challenge |
| https://obgz.hostedwise.nl/ | 200 | "BICAT WWW Gateway", refresh to `/cgi-bin/bx.pl` |
| https://obgz.hostedwise.nl/cgi-bin/bx.pl | 403 | same Cloudflare challenge |
| https://rijnbrink.hostedwise.nl/ | 403 | Apache "403 Forbidden" from the origin (iso-8859-1) |
| https://rijnbrink.hostedwise.nl/cgi-bin/bx.pl | 403 | same Cloudflare challenge |
| https://rotterdam.hostedwise.nl/restapi/, /restapi/v1/, /restapi/title?q=dvd | 403 | Tomcat "HTTP Status 403 – Forbidden" (the API is there and refuses keyless calls) |
| https://rotterdam.hostedwise.nl/restapi/doc/index.html | 302 | redirect, not followed |

## How the catalog gets its data (what could be learned)

- hostedwise.nl hosts serve the classic Wise/BICAT OPAC, `/cgi-bin/bx.pl`, a server-rendered Perl CGI. Its
  parameters are `;`-separated (`vestnr=<branch>`, `var=`, `event=`). The whole script is behind the Cloudflare
  challenge, so its search, facet (material type) and paging parameters couldn't be seen.
- The newer Wise web catalog reads the Wise REST API at `/restapi/`. The root page's CORS headers allow
  `wise_key, wise_session`. OCLC's docs (help.wise.oclc.org/Wise_Rest-API, "03 Authentication" and "04 Discovery")
  say every public-domain call, including Discovery search, `/title/<id>` and
  `/branch/{branchId}/titleavailability/{titleids}`, needs a `WISE_KEY` header. That key is calculated from an
  application name, an API-ID and an API-KEY that OCLC issues to each application, so it is not a key "already in
  the public page". The public page that might embed one sits behind the wall anyway.
- Endpoints, format filter (Dutch "dvd", "blu-ray", "game/spel"), page size, caps, covers and availability:
  **unknown**. There are no per-library counts.

## robots.txt

- *.hostedwise.nl (rotterdam, webcat, fers, obgz, rijnbrink): `User-agent: * / Disallow: /`. It disallows **every**
  path, including `/cgi-bin/bx.pl` and `/restapi/`. Even past the wall, copying would go against robots.txt.
- *.wise.oclc.org: robots.txt itself answers the Cloudflare block (403), so it is unknown.

## id rule (implemented, tested)

- `wise.<host>` (lowercase), for one-label subdomains of `wise.oclc.org` or `hostedwise.nl` only. Anything else is
  null, including the bare `wise.oclc.org`/`hostedwise.nl` and `help.wise.oclc.org.evil.com`.
- Plus `_<vestnr>` when a hostedwise link names a branch (`?vestnr=8422` or `;vestnr=8422`), with characters
  `[a-z0-9-]` only: `wise.fers.hostedwise.nl_8422`, `wise.webcat.hostedwise.nl_0001`. Note that webcat's own home
  page sends visitors to `vestnr=0001`, so a pasted webcat link usually carries that scope.
- recordTemplate: **unverified**. No record page could be opened. It returns the catalog start page
  (`/cgi-bin/bx.pl[?vestnr=..]` or `/`), not a per-record link.

## What it would take (not done)

- An OCLC-issued Wise REST API key (API-ID + API-KEY) for Nomad Library. That might come through a library that
  asks OCLC, or through OCLC itself. With a key, the Discovery search plus titleavailability is the natural route.
  The robots.txt `Disallow: /` on hostedwise.nl still needs the operator's explicit OK.
- Or an allowlisting by OCLC of the copier's traffic on wise.oclc.org. The US block may depend on IP reputation:
  GitHub runner IPs were not tested.
