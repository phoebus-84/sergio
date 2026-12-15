# ADR-0071: A library file is served to a signed address, and only under the gateway's own names

## Status

Proposed; accepted when the change that implements it (#221) is merged. Decides no
more than what the code now does. Amends what
[ADR-0030](0030-secrets-are-environment-only-and-dev-auth-is-explicit.md) left public on the gateway:
`/library/` is no longer outside its credentials. The recipe below is versioned with
the contracts ([ADR-0017](0017-contracts-are-versioned-in-a-dedicated-module.md)), in
`studio/contracts/src/library-signature.mjs`; the signing route's answer has a schema
([ADR-0063](0063-the-answers-a-client-of-the-gateway-reads-are-schemas.md)).

## Context

The gateway served every file of the library under `/library/<path>` with no
credential, so that the studio could put a film in a `<video src>`, which cannot send
an `Authorization` header (#221). Anything that reached the port read every file of
every film: the script, the notes, the manifests, the cut, the journal. A web page of
any site could show a film's pictures and sound in its own `<img>`, `<video>` or
`<audio>` once it knew or guessed a path, and the paths are regular. The gateway did
not look at the name it was called by, so a page whose own name was pointed at
127.0.0.1 after it loaded (a DNS rebinding) was of the gateway's origin to the browser
and could read the files with `fetch`. A link inside the library that led out of it
was followed.

The desktop application, Sergio Studio, is a webview of another origin than the
gateway's (`tauri://…`, `http://tauri.localhost`) that starts the gateway on loopback
with a token it keeps. A cookie set by the gateway is a third-party cookie to it, and
is not sent by its media elements.

## Decision

**A request under `/library/` carries a credential: a signature in the address, for
one path and a short time, or the token or the operator's key in the `Authorization`
header. And every request, on every route, is refused unless the name it calls the
gateway by is one the gateway is configured for.**

### The signed address

`/library/<path>?exp=<time>&sig=<signature>`, where:

- **The path** is what the address names after `/library/`, each segment
  percent-decoded once, joined by `/`, prefixed with `/library/`:
  `/library/tide/output/first%20cut.mp4` is signed as
  `/library/tide/output/first cut.mp4`. An address names no path, and is refused
  (403), when it holds an empty segment (a doubled or trailing slash), `.` or `..`
  (written so or encoded), a segment that does not decode, or a segment that holds,
  decoded, a `/`, a `\` or a NUL. Nothing else is normalised: case and Unicode are
  signed as written.
- **The time**, `exp`, is when the signature stops opening the file: whole Unix
  seconds, written without a sign or a leading zero.
- **The key** is derived from the gateway's token (the agent's, `.gateway-token` or
  `token.preShared`): `K = HMAC-SHA256(key = the token's UTF-8 bytes, message =
  "sergio/library-signature/v1")`. The token itself is never in an address, and a
  signature or the key tells nothing of it. The operator's key signs nothing: a client
  that holds only it asks the route below.
- **The signature** is `base64url(HMAC-SHA256(K, exp + "\n" + path))`, without
  padding: 43 characters.
- **The gateway compares** the signature with the one it makes, in constant time
  (`timingSafeEqual`), before it reads the time, then refuses one past its time
  (`SIGNATURE_EXPIRED`) and one whose `exp` is more than **twelve hours** ahead of its
  clock, with a minute's slack for a client's clock (`SIGNATURE_TOO_LONG`): a
  signature lives at most a working session, and a token's holder cannot make an
  address that opens a file for good. A signature that does not open the path is
  `SIGNATURE_INVALID`. Each is a 403 with the reason in `details.reason`; an address
  without `exp` and `sig` (or with either twice) is a 401.
- **The path signed is the path served.** The file served is the one the library
  holds under exactly the names signed: it is refused (404) when a symbolic link leads
  out of the library, when the file or a symbolic link's target is a dot file or in a
  dot folder, when
  it is no file, and when the disk found it under another case than the one signed (a
  disk that folds case, macOS's or Windows', would otherwise serve `RENDER.MP4`'s
  signature from `render.mp4`). A symbolic link that stays inside the library is
  served under the name signed. A hard link cannot be told from a file: one made
  inside the library to a file outside it is served as the library's own. Ranges
  are answered as before.

Worked example, held by `studio/contracts/test/library-signature.test.mjs` and the
gateway's `test/library-signature.test.ts` ("the ADR's worked example"):

| | |
|---|---|
| token | `example-token-not-a-real-one` |
| address's path | `/library/tide/output/first%20cut.mp4` |
| path signed | `/library/tide/output/first cut.mp4` |
| `exp` | `1767225600` (2026-01-01T00:00:00Z) |
| `K`, in hex | `6820432b2ac2c07548290d6c1309ce617818cc2b7ae8e9c9be8800bb255ed5cb` |
| message | `1767225600\n/library/tide/output/first cut.mp4` |
| `sig` | `SQueUAx86x14IQuIcu7ptryqCvNQMOZyx8_nCvEu1X8` |
| address | `/library/tide/output/first%20cut.mp4?exp=1767225600&sig=SQueUAx86x14IQuIcu7ptryqCvNQMOZyx8_nCvEu1X8` |

### Who signs

- **A client that holds the token** signs itself, with the recipe: the desktop
  application, which starts the gateway with a token it keeps.
  `signLibraryPath` and `signedLibraryUrl` in `@studio/contracts/src/library-signature.mjs`
  do it with Web Crypto, in a browser or in Node.
- **A client that would rather ask**, or holds only the operator's key (the web
  studio), asks `POST /api/library/signatures` with `{ paths, life? }`: up to a
  thousand paths as the gateway's answers give them, signed in one request, for
  `life` seconds (one hour unless asked, at most twelve). It needs the token or the
  operator's key, and answers `LibrarySignatures` (`library-answers.schema.json`): the
  `expires` they share and, for each path, its signed address. A path the mount
  would serve nothing at refuses the request (400).
- **The `Authorization` header opens the mount**, with the token or the operator's
  key as every other route takes them: a client that reads a file with `fetch` sends
  its header and needs no signature. The token in the address (`?token=`) opens
  nothing.

### The name the gateway is called by

Every request, public routes (`/health`, `/openapi.json`), the WebSocket's upgrade
and a preflight included, is refused (403, `details.reason: "UNKNOWN_HOST"`) unless
its `Host` is:

- a loopback name, `127.0.0.1`, `localhost` or `[::1]`, at the port the gateway bound
  (a `Host` without a port names port 80);
- the host the gateway is bound to, when that is a name and not a wildcard;
- a name its configuration lists in `allowedHosts`: `name` at the bound port, or
  `name:port` at that port (a proxy in front of it).

What calls it today names one of these: the web studio, built or served by Vite,
calls the address it is given (`127.0.0.1:5198` by default); the agent's tools and
MCP server, the address the gateway starts them with (`AVG_GATEWAY_URL`); the
desktop application, `127.0.0.1:<port>` or `localhost:<port>`. A request the
gateway's own code injects (`app.inject`, its tests) comes over no socket and names
`localhost:80`; its port is not held to the bound one, its name is.

### The log

A request's logged URL shows `exp` and hides `sig`, as it hides `token`
(`redactUrl`). A refusal of the mount is logged at `info` as a refusal, never as an
error; `/library/../x` answers 403.

## Consequences

- **A client must act.** An `<img>`, `<video>` or `<audio>` pointed at a bare
  `/library/…` address shows nothing: it is answered 401. A client signs the paths
  it shows (itself, or through the route) and `fetch`es with its header. The paths
  the gateway's answers give (`url`, `renderUrl`, `posterUrl`, a footage's `url`, a
  frame's or a render's `url`) are unchanged and unsigned: they live longer than a
  signature. The web studio asks the route for four hours, and a timer asks again
  every signature it holds five minutes before its end, while a view stays open:
  each `<img>`, `<video>` and `<audio>` of the page drawn with the old address (and
  a video's poster) is given the new one, and the next draw of the path answers it.
  A renewal the gateway refuses is tried again every thirty seconds until it
  answers. A path no element shows and nothing asked for in four hours is
  forgotten, not renewed.
- **A new address reloads a video or a sound** from its start, paused: the web
  studio puts it back where it was, and plays it again if it was playing, once the
  new address has loaded. So a film playing across a renewal jumps once in four
  hours, to where it was. An address copied out of the page (an `Audio` made by
  code) is not reached: it stops opening when its signature runs out, and the
  element's next range is refused. Twelve hours at most, one by default.
- **A signature is a bearer credential for one file until its time.** Whoever reads
  the address (a page's DOM, a log that does not hide it) reads that file until then.
  Nothing revokes one but changing the token, which revokes them all.
- **Whoever holds the token reads every file of the library**, as the agent, which
  holds it, always could on disk. The gateway still refuses to start with its token
  or the operator's key inside the library (the agent could otherwise sign the
  operator's key's path).
- **Another name stops working.** A gateway bound to a wildcard (`0.0.0.0`) and
  called by the machine's name or address on a network answers nothing until that
  name is in `allowedHosts`.
- **The symbolic link that leads out of the library**, followed before, is refused, and so is
  a file reached under another case on a disk that folds case.
- **What the mount does not close:** a process of the person's own account reads the
  library on disk, as before. The mount now gives nothing to anything that holds no
  credential of the gateway, other users of the machine and other sites included.

## Not chosen

- **A cookie** set by an authenticated call (`HttpOnly`, `SameSite=Strict`): the
  desktop application's page is another site than the gateway, so its media elements
  would not send it; and a cookie opens every file to every request of the browser
  while it lives.
- **The token in the address** (`?token=`, as the WebSocket takes it): one address
  leaked would open the whole API, not one file for an hour.
- **Retiring the mount for the authenticated file route** (`…/file/*`, which serves
  ranges): a media element still cannot send its header, so that route would need
  the same signature; the mount keeps the addresses the answers already give.
- **Signing with the operator's key**: the agent, which holds only the token, would
  then need a route to read a file it can read on disk; and the operator's key signs
  human decisions, which a file's address should not be one derivation away from.
