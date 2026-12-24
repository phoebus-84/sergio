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
(`ignored`), which it did not ask and why (`notAsked`), what a provider says of
its own answer (`said`: none of its films has the credits asked for), and which
failed. No more than 4 MB of an answer is read.
`save` reads the still again, downloads it only from the hosts its provider
names, at every redirect, up to 40 MB, and refuses bytes that are no picture.
`preview` saves the small picture a search gave as a still's `previewUrl`, for
whoever shows it by another way than its address: the same hosts and pace, 8 MiB
at most, asked once and after the searches and saves that wait, and only a PNG, a JPEG, a GIF or a WebP by its bytes.
The requests are `@av/archive-media`'s: they say who asks, are spaced per host
and retried when the server says so.

## Providers

| id | Site | Searched by | Pictures from | Pace |
|---|---|---|---|---|
| `film-grab` | film-grab.com | film, director, cinematographer, year, genre | `film-grab.com` | a request a second |

`film-grab` answers with stills of ten films at most, taken from the whole of
each gallery; a film's page shows its first 65. It does not search by `words`:
the site says nothing of what is seen. A genre is one of the site's own, and
one it lacks is answered with those it has. The site does not own the stills
and says so: its words are each still's `terms`.

## A new provider

One file with a `StillsProvider`, added to `PROVIDERS`. `searches` says what it
can be searched by, `genres` the only ones it takes if it has a list, `hosts` the only hosts it is asked at and `downloadHosts`
the only ones a picture comes from, both over https and at every redirect,
`minIntervalMs` the least time between two requests, for all of a process:
`createStills` can be told a slower pace, never a faster one. While
`unverified` has anything in it nothing calls the provider. Read the site's
terms and its robots file before writing one, and test it on recorded answers:
no test asks a site.

`@av/reference-stills/testing` has a provider that is nobody's, and a `fetch`
that serves its pictures and refuses every other address.
