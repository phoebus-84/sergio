# ADR-0100: What the archives are asked goes only where the provider says

## Status

Proposed; accepted when the change that implements it is merged. Builds on
[ADR-0095](0095-research-has-a-shape) (whose stills are asked by the same
client). Supersedes nothing.

## Context

`@av/archive-media` searches some thirty archives and downloads from them. What
an archive answers is its own: a file's address, a redirect. The rule that such an
address decides nothing by itself, neither which host is asked nor what is sent
to it, was written nowhere, and the package did not hold it.

The machine that asks is a person's, or a server, inside a network of its own.
What an outside answer names must not decide what is asked there.

## Decision

1. **A connection is made only to a public address.** One guard, where the
   connection is made (`packages/public-fetch/src/public-address.ts`): it
   resolves the name, and the address it looked at is the one connected to. So
   it holds for a first address, for every redirect, and for a name that changes
   what it resolves to. Refused are loopback, private, link-local, carrier-grade
   NAT, unspecified, multicast, reserved and documentation ranges; of IPv6, all
   but what is given out to the internet; and an IPv4 address written in IPv6 is
   held as itself. A name with one such address among others is refused. An
   address written as numbers is held the same. Only a test gives a shorter list.
2. **Over `https`**, the first address and every redirect, five at most.
3. **Every provider names its hosts.** `hosts`, where it is asked, and
   `downloadHosts`, where its files are. An archive with a provider that leaves
   one out is not made, and a test walks them all. Whoever uses the client by
   itself and names no hosts is held to the host it starts at.
4. **`any-public` is a word, not a gap.** Two providers say it of their files:
   `openverse`, which gathers what many sites keep and links to each file on its
   site's own host, and `illustrations`, which lists Openverse's. They keep 1 and
   2. Commons and the Internet Archive do not need it: their files are on
   `upload.wikimedia.org`, and on `archive.org` and the machines it keeps them on
   (`.us.archive.org`, `.ca.archive.org`).
5. **A key stays with its host.** On a redirect to another host, though it is
   one of the provider's, only headers known to be plain go on: any other may be
   a key, whatever it is called. If the key is in the address, or the redirect
   has put it in the next one, the request is refused, a download's as a search's,
   however the address spells it. It is taken out of an answer the same way. The archive tells the
   client the key's value, so a new provider need not call it by a known name.
6. **A JSON answer is read up to 32 MiB**, counted while it is read. The longest
   known are whole catalogues and items of thousands of files, a few MB each.
   That is from their contents as known, not a measure.
7. **A refusal says the host and why**, as `host-refused`: not what a name
   resolved to, nor what was answered.

8. **The rule has a home of its own**, `packages/public-fetch`: `fetchPublic` asks
   an address anywhere on the internet, `fetchFrom` only the hosts it is given.
   Both hold 1, 2, 5 and a size that is always said. Which hosts, which keys, how
   often and how long to wait stay with whoever asks. It is not in the archives'
   package, because a package that asks a model's provider has the same need and
   no use for an archive's client.

## Consequences

- An archive that moves its API or its files to a host it did not have before is
  refused, and says which host, until the provider's list is changed. A new
  provider is written with its two lists.
- A file Openverse links to over `http` is no longer fetched.
- Where names resolve to addresses that are not public (some VPNs and proxies
  answer every name so), the archives are not reached.
- The archives' client asks by `guardedFetch`, the guard of 1 alone. A `fetch`
  given to it takes its place and has to hold addresses itself.
- For a series' episode nothing differs: an archive is searched for a film's shot
  and for an episode by the same package.
- The cost, on a server of the same machine, each search on a connection of its
  own (the guard's worst case): 1.03 and 1.02 times the same search without it,
  in two runs where the quiet search was 1.03 and 1.06 times itself, so within
  what the measure can tell. A search there takes under a millisecond; one of a
  real archive waits for the network.

**Left open.**

- The hosts are those of the providers' code and of the answers recorded in the
  package's tests. No archive was asked for this change, and a redirect none of
  those shows is refused until it is listed: `test/live.test.ts` is to be run once
  on an open network before a release. Connections over real IPv6 were not tried.
- A key is found as it is or percent-encoded. Encoded otherwise, in base64 for
  one, it is not seen.
- Some lists of files' hosts are wide because the archive is: `.us.archive.org`
  and `.ca.archive.org`, `upload.wikimedia.org`, `cdn.jsdelivr.net`, `.fbcdn.net`,
  `.lottiefiles.com`, `.ccmixter.org`, `.jamendo.com`, `.pixabay.com` and
  iNaturalist's bucket hold what many people put there. That matters for what
  becomes a file of the library, not for what is asked: a file is still held to
  its licence, and to being the medium it says.
