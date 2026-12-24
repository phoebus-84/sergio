# ADR-0109: What a search found is shown by the engine, and what can be searched is listed by it

## Status

Proposed; accepted when the change that implements it is merged. Builds on
[ADR-0100](0100-what-the-archives-are-asked-goes-only-where-the-provider-says.md) and
[ADR-0101](0101-what-a-providers-answer-names-is-fetched-only-as-public.md) (where an
address somebody else gave is fetched, and how), on
[ADR-0085](0085-the-gateway-runs-the-agents-tools-for-the-operator.md) (a person runs the
agent's tools) and on [ADR-0095](0095-research-has-a-shape.md) (stills are references, never
material). Amends [ADR-0071](0071-a-library-file-is-served-to-a-signed-address.md): one name
under `/library/` is no folder of the library.

## Context

A person searches the archives and the reference stills from the application's window, with
Sergio's own tools. A result names its small picture by an address on its provider's host. The
window draws pictures only from itself and from the engine, and stays so: opening a page of
results is not telling every archive's host who is looking.

Which archives there are, what each has, what key it needs, what licences it gives and what it
can be asked by was in the providers' code and in no answer. A client would have kept a table
of its own. How many results were left out for their licence was in a sentence.

## Decision

### A preview is the engine's

1. **Each result has an address at the gateway.** When a run of `pva_search_media` or
   `pva_search_reference_pictures` ends, the gateway gives each candidate and each still
   `preview`: `/library/.archive-previews/<name>`, or null when its archive gives no picture.
   `previewUrl` stays beside it. An agent that calls the tool itself has no `preview`: no
   gateway answers it.
2. **The name is a digest and says nothing else.** What it stands for is in the gateway's
   memory, put there by a search's own result. The latest 20,000 are known, which is more than
   all the searches whose runs the gateway keeps can name. No route takes an address. Who has a
   name reads a picture any operator of this gateway could have searched for, and needs the
   gateway's credential all the same.
3. **It is read as a library file is**: signed by the same recipe or by
   `POST /api/library/signatures`, or with the `Authorization` header. A client that shows the
   library's files does nothing new. `.archive-previews` is a name of the mount: a folder of the
   library whose name begins with a dot is not served there, so it hides none.
4. **It is fetched when it is first asked for**, never by the search; asked by several at
   once, once. It is asked of the site once: a failure is said, and whoever wants it asks again.
5. **By the provider's own client**, the one the search used, so ADR-0100 and ADR-0101 hold it
   with no second way to fetch: over `https`, at a public address, each redirect checked, only
   at hosts the provider declares. Those of an archive's previews are a list of their own
   (`previewHosts`), since some are on neither the hosts it is asked at nor those its files are
   on; a still's are those of its pictures. film-grab.com is asked one thing a second, previews,
   searches and saves counted together. **Previews go last**: whatever else waits for the same
   site, a new search or a save, leaves after the request at work and before all of them. The Art
   Institute of Chicago's picture server answers only who names itself in the header its API
   documents: its provider says that header, and the address is `clientPreviewUrl`, which a viewer
   could not open.
6. **8 MiB and 15 seconds at most**, 5 for a still, whose site is asked one thing at a time; the time counted from when the request leaves, not while it
   waits its turn. Nearly every preview is under some hundred kB; the heaviest known kind is an
   animated GIF of a few MB. That is from what the providers give as known, not a measure.
7. **Only a PNG, a JPEG, a GIF or a WebP, by its bytes**, whatever the site called it. An SVG is a
   document: it is drawn here, 512 px on its long side, and the PNG is what is kept and given.
   **Nothing of it is read in the engine's own process**, which looks at how it begins and at its size
   and waits. A process of its own reads it as XML (`saxes`, ISC), writes it again with what may be
   drawn, so that what is drawn is what was read, and draws that. Left out are the doctype, comments,
   the link of an element that loads nothing (`<a>`) and a picture on the web, which is not asked, or
   of a kind its bytes do not tell. **A picture that names a file is refused, whether or not the file is
   there**: the renderer before drew the rest of one whose file was missing.
   Its bounds, each refused with its own reason:

   | What | Bound | Why |
   | --- | --- | --- |
   | elements one inside another | 256 | drawing programs nest groups some tens deep; what reading one costs grows with its depth |
   | attributes of an element | 500 | the root of an Inkscape file has some forty |
   | elements and texts | 1,000,000 | the renderer's own |
   | pixels of the pictures it carries, all together | 64 million | 256 MiB of them, a quarter of what the renderer may take |
   | pixels it is drawn on | 64 million | the same |
   | entities | 100 of 1,000 characters, plain text, adding 1 MiB | a dozen are usual, the names of namespaces |
   | its size | 1 MiB for a preview, 32 MiB for `pva_fetch_media` | |
   | time, to read and to draw | 5 seconds for a preview, 60 for `pva_fetch_media` | |
   | memory | 256 MiB to read, 1 GiB to draw | V8's own bounds, the same on every system |

   What draws is `@resvg/resvg-wasm` 2.6 (MPL-2.0): the renderer the repository had, by the same
   authors, as WebAssembly, where it **has no way to a file or to the network**, whatever the reading
   lets through. It reads no font and runs no script. It is slower: on one machine 0.6 s for an icon,
   nearly all of it the start of the process; 3 s for 2.3 MiB of small paths, where the one before took
   1; 27 s for 23 MiB, where it took 5.
   The process is one of two at once at most and is given none of the engine's settings. It is ended
   when its time is over or when it is told to stop; and since the work is on a thread, it ends itself
   when its time is over or when the engine is gone. **On a Node that cannot bound a drawing's memory
   none is drawn**, and the reason says so: 18, 20, 22 and 24 can (`--wasm-max-mem-pages`, tried on each).
   A place among the two is waited for as long as the drawing itself may take.
   Why one is not drawn is a code of a fixed list, in the answer's `details.reason`. What is of the moment
   (`too-slow`, `too-busy`) is `PREVIEW_UNAVAILABLE`, and may be asked again. What is wrong with the
   installation (`not-started`: a file of what draws is missing, or Node cannot be run; `no-bound`) is
   `PREVIEW_DRAWING_UNAVAILABLE`, not laid on the picture, and in the log once. The rest is
   `PREVIEW_NOT_A_PICTURE`.
   `pva_fetch_media` draws an SVG by the same function, says the reason in its answer, and names the
   pictures it left out; it stops with its run.
8. **Given as a picture and nothing more**: the type of its bytes, `nosniff`, and a policy
   (`default-src 'none'; sandbox`) by which a page opened at its address runs nothing. A refusal is
   `nosniff` too.
9. **Kept in the engine's own cache**, `~/.cache/sergio/archive-previews`, on every system, beside
   the archives' answers and the models, which are there already: never in a library, in no journal, among no assets. 256 MiB and seven days from when
   it was fetched, held at each write and looked through when the gateway starts and every hour
   that something is written; the oldest go first.
10. **What cannot be given is a refusal with its reason** (`PreviewRefusal`), and the search's
    result is whole without it: `PREVIEW_NOT_KNOWN` (404), and `PREVIEW_UNAVAILABLE`,
    `PREVIEW_HOST_REFUSED`, `PREVIEW_TOO_LARGE`, `PREVIEW_NOT_A_PICTURE`, `PREVIEW_DRAWING_UNAVAILABLE` (502). After a restart
    the previews of the searches made before answer the first, as their runs are forgotten; a
    search that names one again has it, from the cache if it is still there.

### The archives are listed

`GET /api/archives` answers every provider of media, then every provider of stills, each from its
own declaration: its name and site, the media it has, the key it needs and whether it is set, the
licences it can give and whether each item says its own, whether its results have a picture, what
its search is asked by, with the parameter of the tool that takes it and the values when it has a
list of its own (film-grab's genres), and what its results are for: `material`, by their licence
and the channel's policy, or `reference-only`. The gateway and the agent name no provider for it.
A test runs a sample of every provider and holds what it declares to what its code gives; one
added without a sample fails.

The list is the same for every unit, so it takes none. What a channel allows is in a search's
answer (`policy`, and each candidate's `allowed`).

**A key counts from when it is there.** The list and the searches read the keys each time, and the
archives' client is made again when one changed. A gateway had to be started again before.

### The count is a field

`leftOut` of `pva_search_media`'s details: `licence`, how many the policy does not allow, and
`size`, how many it allows that are smaller than the channel takes. The sentence's one number is
their sum. Both are 0 when nothing is left out.

## Consequences

- A client signs `preview` as any library path and draws it. It shows no address of a provider.
- The provider sees the engine's address and name (`User-Agent`) for the previews that are
  looked at, and not the window's.
- A preview takes a connection of the window until it is given. A page of stills is shown at one a
  second, and an icon takes the start of a process, some tenth of a second.
- A provider that moves its previews to another host shows none, with the host in the gateway's
  log, until its list is changed.
- `Provider` of `@av/archive-media` has six more things to declare, one of them optional; one written elsewhere has to
  say them.
- For a series' episode, a film, a scene and a shot the previews and the list are the same.

## Alternatives considered

- **A route that takes the address, signed.** It would live past a restart, and make of every
  signature a fetch.
- **The run's own route, with the result's number.** Read-only runs are forgotten after twenty, of
  all units together, while a page of results is still open.
- **A prefix of its own beside `/library/`.** The recipe signs `/library/` paths alone: every
  client would have needed another.
- **Fetching with the search.** Thirty downloads before an answer, for pictures nobody may scroll
  to.
- **Serving an SVG with a policy that stops its scripts.** It would rest on the policy alone.

**Left open:**

- **A file brought in as a step of the history**: `pva_fetch_media` and `pva_reuse_local_media`
  still write with no line in the journal.
- **A search of the web** ([#328](https://github.com/phoebus-84/sergio/issues/328)), **a route that
  installs the model that finds by meaning, and results by the page.**
- **Freesound's previews are sounds**, and are not given.
- **The hosts are those of the code, its recorded answers and the providers' documented shapes.** No
  provider was asked for this change: `test/live.test.ts` of the package is to be run on an open
  network before a release.
- What `pva_mapillary` and `pva_poly_haven` find is text, and has no preview.
