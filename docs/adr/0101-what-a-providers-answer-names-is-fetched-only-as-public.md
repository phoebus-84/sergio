# ADR-0101: What a provider's answer names is fetched only as public, and a key stays with its host

## Status

Proposed; accepted when the change that implements it is merged. Builds on
[ADR-0100](0100-what-the-archives-are-asked-goes-only-where-the-provider-says)
(the guard, `packages/public-fetch`) and
[ADR-0088](0088-what-a-tool-makes-is-in-the-history-like-an-edit) (what a
provider made is owed). Supersedes nothing.

## Context

A provider that makes a picture, a clip or a place in three dimensions answers
with addresses: of the file it made, of where to ask how a job is going, of
where to put a person's file. Those addresses are the provider's word, and a key
is for the provider's own host.

ADR-0100 settled the same matter for the archives. The machine that asks is a
person's, or a server, inside a network of its own, and what an outside answer
names must not decide what is asked there, nor who is given a key.

## Decision

1. **A file a provider made is fetched only over `https`, from a public address,
   each redirect checked, up to a size.** By `fetchPublic`: the hosts are not
   listed, because fal and Atlas put files on storage hosts that nothing in the
   code or its fixtures names with certainty.

   | What | Limit | Why |
   | --- | --- | --- |
   | `fetchOwed` (every tool, and an integration's `money.fetch`) | 2 GiB | an archive's download has it; a minute of video at 100 Mbit/s, more than models give, is 750 MB |
   | `@av/fal-media`'s `HttpDownloader`, which `tools/generate-h3-from-motion-plan.mjs` uses too | 2 GiB | the same |
   | `@av/worldlabs-atlas`'s `fetchBytes` | 2 GiB | twice what Atlas takes as an upload |
   | a sample a Strudel piece asks for, with `network: true` | 256 MiB | some 25 minutes of sound |

2. **fal's key goes to fal alone.** The addresses a job is followed at
   (`status_url`, `response_url`, `result_url`) are asked only at the origin of
   the queue or of the API the client was made for; any other is refused before
   the key is sent, naming the host, the job, and how to have its result. The
   agent's own requests with it, a picture's (`fal.run`) and a price's
   (`api.fal.ai`), are asked of that host alone. No redirect takes it elsewhere.
3. **Atlas's key goes to its API root alone.** It did already: every address that
   carries it is made from the root, and no redirect is followed. A test holds it.
4. **A person's file is sent only to a public address over `https`**, without the
   key, and is not sent on by a redirect. The storage host is the provider's to
   choose, so it is not listed.
5. **The other keys follow no redirect**: RunPod's, ElevenLabs's, OpenAI's and
   ChatGPT's, and fal's when the gateway checks it. Each goes to the host its
   client was made for. A redirect of RunPod's API is refused with both hosts.
6. **A job's download, and a model's for a ComfyUI workflow**, is asked over
   `https` at every hop, five at most, up to 100 GiB: a model's weights come in
   files of tens of GB.
7. **What the scene composer gives ffmpeg is a file**: each input is opened with
   `-protocol_whitelist file,crypto,data`. Nothing calls `composeVideo` but its
   own command line, and the package does not export it; it is held all the same.
8. **The browser that plays a Strudel piece has no network of its own.** Nothing
   resolves in it, and WebRTC sends nothing. With `network: true` what a piece
   asks for is fetched outside the browser, by 1. A piece opens no WebSocket,
   WebRTC or WebTransport connection, with the network allowed or not: it needs
   files, and a connection the browser makes is one this guard does not see.
9. **A transport or a `fetch` given to a client takes the guard's place**, and has
   to hold addresses itself. Only tests give one.

**Left as a person configured it.** These are local or private by design, and
are not to be brought under this rule:

- a ComfyUI server's address (`packages/comfyui`), on this machine or a person's;
- `AVG_GATEWAY_URL`, the gateway;
- `AVG_TTS_WORKER_URL`, the speech worker;
- the S3 endpoint of the media store (`studio/runtime/src/media-remote.ts`);
- `api` of a RunPod machine in a machines file (*amended by
  [ADR-0114](0114-a-credential-goes-only-to-a-host-the-engine-or-a-person-names.md):*
  its host is RunPod's own, or the one the environment names). What is held of it: `https`, the
  key to that host alone, no redirect; a pod is stopped at the host its lease
  recorded;
- `FAL_BASE_URL` and `WLT_API_BASE_URL`: whoever sets one says where the key goes
  (*amended by ADR-0114:* in the environment the process is started with, and in no file).
  A stand-in for Atlas on this machine (`http://127.0.0.1`) answers for the API
  and no longer for the files: the addresses it gives to upload to and read from
  are an answer's, and are held to 1 and 4. The package's fake takes its place
  in tests.

## Consequences

- A provider that gives a file's address over `http`, or follows a job on a host
  the client was not made for, is refused with the host's name. The job is made
  and paid for by then: what is said of it names the request, or the address, to
  have it again with (ADR-0088).
- **No proxy is used.** An engine that reaches the internet only through one
  cannot fetch a provider's file, nor ask fal for a picture or a price. The person
  sees the tool's own words and why: the host, "its name did not resolve here, and
  no proxy is used to reach it", at once, or "Connect Timeout Error" after ten
  seconds, with how to have the file again. Node's own `fetch` uses no proxy either unless `NODE_USE_ENV_PROXY` is
  set, so this is new only there.
- Where names resolve to addresses that are not public (some VPNs), a provider's
  file is not reached, as an archive is not.
- A sample that could not be asked is a problem of the piece, `refused-request`,
  with its reason, and so is a connection a piece tries to open.
- For a series' episode nothing differs: the same tools fetch for an episode and
  for a film's shot.

**Left open.**

- `packages/infographics/src/InfographicVideo.tsx` loads `image.src` in a browser,
  which this guard does not see.
- A job's `sha256` is required on a rented machine and optional elsewhere. Whether
  to require it everywhere is the owner's to decide.
- A job's download and a ComfyUI model's are held to `https`, and not to public
  addresses: the line runs on the machine the job runs on, by curl, which has no
  such guard, and this package is not there. On a rented machine a `sha256` is
  required.
- A connection a Strudel piece tries from a worker is stopped, and may not be in
  the piece's `requests`: the page is told of its own alone.
- The WebRTC switch was tried in the Chrome and the headless shell this was made
  with. A test holds it with the Chrome that is there; a Chrome that ignored the
  switch would be held by the page's refusal alone.
- A job's `git clone` checks `https` on the address it is given, and leaves
  redirects to git.
- curl before 8.4 holds a download's size only when the server says it; there the
  shell's `ulimit` holds it, where the shell has one.
- No provider was asked for this change. The hosts are those of the code and its
  fixtures.
