# @av/reference-stills

Stills of films, to look at. A provider is a site that shows them; it is
searched by words, film, director, cinematographer, year or genre, and answers
candidates with a preview, the page and the film's credits. One can be saved,
with its credits. The package knows nothing of episodes or the studio.

A still is a frame of somebody's film. Nothing here says it may be used: for
media that may, with a licence anyone can verify, see `@av/archive-media`.

```ts
import { createStills } from "@av/reference-stills";

const stills = createStills({ userAgent: "my-app/1.0 (https://example.org)" });
stills.providers();                                  // which are ready, and what the others wait for
const found = await stills.search({ director: "Ada Rowe", year: 1975 });
const saved = await stills.save(found.stills[0].provider, found.stills[0].id, { dir, name: "wet-glass" });
// saved.file, saved.mime, saved.width × saved.height, saved.still.film, saved.still.pageUrl
```

`search` says which providers it asked, what of the query each did not look at
(`ignored`), which it did not ask and why (`notAsked`), and which failed.
`save` reads the still again, downloads it only from the hosts its provider
names, at every redirect, up to 40 MB, and refuses bytes that are no picture.
The requests are `@av/archive-media`'s: they say who asks, are spaced per host
and retried when the server says so.

## Providers

| id | Site | State |
|---|---|---|
| `film-grab` | film-grab.com | **Unfinished: it is never asked.** `src/film-grab.ts` lists what must be verified first: the site's terms and robots file, how it is searched, what it answers, where its pictures are served from, what it says of who owns them. |

## A new provider

One file with a `StillsProvider`, added to `PROVIDERS`. `searches` says what it
can be searched by, `downloadHosts` the only hosts a picture comes from. While
`unverified` has anything in it nothing calls the provider. Read the site's
terms and its robots file before writing one, and test it on recorded answers:
no test asks a site.

`@av/reference-stills/testing` has a provider that is nobody's, and a `fetch`
that serves its pictures and refuses every other address.
