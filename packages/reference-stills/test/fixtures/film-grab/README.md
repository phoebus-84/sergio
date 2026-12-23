# What film-grab.com answered

Read on 23 December 2026 from the site's own interface, and trimmed to what
`src/film-grab.ts` reads: a film's number, page, title and credits, and a few of
its gallery's links (the site gives up to 65 a page). No picture is here, and
nothing of who wrote a page or commented on it.

| File | Asked |
|---|---|
| `search-cinematographer.json` | `/wp-json/wp/v2/posts?search=roger+deakins`: 3 of the 10 films of its first page |
| `page-of-films.json` | `/wp-json/wp/v2/posts?offset=1500`: 4 films whose credits are written differently (two directors, no cinematographer, a title with an entity) |
| `film.json` | `/wp-json/wp/v2/posts/6`: one film, whose pictures' names have spaces and brackets |
