# @av/public-fetch

A `fetch` for an address somebody else gave: a file's, in a provider's answer; a
redirect's. It knows nothing of who asks, or of what for.

```ts
import { fetchFrom, fetchPublic } from "@av/public-fetch";

// Anywhere on the internet.
const picture = await fetchPublic(address, { maxBytes: 40 * 1024 * 1024 });
// Only of these hosts; a dot first: any under it.
const answer = await fetchFrom(["api.example.com", ".cdn.example.com"], address, { maxBytes: 1024 * 1024, headers: { Authorization: key } });
```

Both give a `Response`, and hold:

- **https**, the first address and every redirect, five at most (`maxRedirects`),
  each checked before it is asked;
- **public addresses**: the name is resolved, and the address connected to is the
  one that was checked. Private, loopback, link-local and other reserved ones
  are refused, in IPv4 and IPv6, by name or by number;
- **a key to its host**: on a redirect to another host only plain headers go on,
  and a request with one of its keys in the address or the body is refused. A key
  in a header need not be said; one in the address or the body is named in `keys`;
- **a size**: `maxBytes`, always said. Reading past it fails.

What is refused is a `PublicFetchError` (`host-refused`, `too-many-redirects`,
`too-large`, `bad-status`) that names the host. So is a name that does not
resolve (`unresolved`). What else failed on the network is `fetch`'s own error.

`guardedFetch` holds public addresses alone: it is what the two ask by. A `fetch`
given in the options takes its place, so wrap `guardedFetch`, not the process's
own. No proxy is used: where one is the only way out, names do not resolve.
