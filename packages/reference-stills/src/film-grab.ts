// UNFINISHED: film-grab.com, stills browsed by film, director,
// cinematographer, year and genre.
//
// Nobody has verified how the site may be asked, so nothing here guesses it:
// no address, no shape of an answer, no host its pictures come from. The
// provider is declared so that a person who asks for it is told what is
// missing. To finish it: verify each point of `unverified`, write `search`
// and `item` from what the site really answers (with recorded answers in
// test/fixtures), fill `searches` and `downloadHosts`, and take `unverified`
// away. If the site does not allow it, take the provider away and say so in
// ADR-0095.

import type { StillsProvider } from "./types.js";

const notReady = async (): Promise<never> => {
  throw new Error("film-grab.com is not asked: how it may be is not verified");
};

export const filmGrab: StillsProvider = {
  id: "film-grab",
  label: "FILMGRAB",
  site: "https://film-grab.com",
  searches: [],
  downloadHosts: [],
  unverified: [
    "whether the site's terms allow a program to search it and to save a still",
    "what its robots file asks of programs, and at what pace",
    "how it is searched: by a page, by a feed or by an interface of its own, and by which of film, director, cinematographer, year and genre",
    "what a search and a film's page answer, and where in them the film, the director, the cinematographer and the year are",
    "which hosts its pictures are served from, and at what size",
    "what it says of who owns the stills, to be kept with each",
  ],
  search: notReady,
  item: notReady,
};
