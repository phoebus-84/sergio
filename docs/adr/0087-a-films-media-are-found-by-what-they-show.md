# ADR-0087: Media are found by what they show, for an episode as for a film, with a model on the person's machine

## Status

Proposed; accepted when the change that implements it is merged.
Builds on [ADR-0046](0046-archive-media-carry-licence-and-evidence.md) (held
media and their policy), [ADR-0048](0048-tools-written-once-served-to-any-harness.md)
(a tool is written once), [ADR-0062](0062-the-engine-ships-as-a-package-per-system.md)
(the packaged engine) and
[ADR-0081](0081-a-files-measures-are-kept-by-its-hash-in-its-projects-cache.md)
(what a machine makes for itself is in `.cache`). Supersedes nothing.

## Context

Media were found by words only: `pva_footage` and `pva_search_local_media`
answer the files whose log or record holds every word of the query. Footage
nobody tagged is not found, and "a lone figure walking home in the rain"
finds nothing in two hundred clips that hold it.

## Decision

- **The index is a package, `@av/media-index`**, that knows no film: vectors
  on disk, three questions (by description; like this one, without
  near-copies; the most different of a list), and an `Embedder` interface.
  Rows and vectors are appended, then one small file that counts them is
  replaced: a crash leaves the index as it was. It holds the model's name,
  which holds its weights' hash, and refuses another.
- **Exact search, no approximate index.** 50 000 vectors of 768 numbers (over
  4 000 clips at a dozen each) are answered in about 140 ms on 4 cores of a
  2.1 GHz Xeon, read from disk at each question with some 20 MB of memory. A
  graph index would add a dependency and a way to be wrong for no time saved
  at this size.
- **Asked from a unit, by the names every unit has** (`channel`, `series`,
  `episode`): an episode of a series, a film (its slug alone), a scene or a
  shot. An episode is answered with what it holds and what the rest of its
  channel holds, held to its series' licences over the channel's, as when it
  fetches. `inUnit` says which files it has already; the others are brought in
  with `pva_reuse_local_media`. Of a file's copies, the asking unit's own is
  the one answered.
- **One index a project, the channel or the film**, in its
  `.cache/media-index/`, made by `pva_index_media_meaning`. An index for each
  episode would read the channel's media again for each. It is ignored by the
  project's repository, in no listing, on no other machine, and lost at no
  cost but the time to make it.
  It holds what each file showed. What is said of a file (tags, scene,
  licence) is read from the log and the records at each question, so an
  annotation counts at once.
- **A clip is indexed by its contact sheet's instants up to a minute**, so
  that an answer's second is a tile the reader can look at; a longer clip by a
  multiple of them, five seconds apart at most, up to 240 (20 minutes; longer
  clips are read more sparsely); and by the middle of each stretch between two
  cuts that these miss. The sheet's twelve alone would step over fifty seconds
  of a ten-minute take. Frames are read from the proxy, not from the sheet,
  whose tiles carry a time stamp.
- **One policy.** Whether a file is admitted is `licenceAllowed` on the
  project's `archiveMedia` settings, for held media as when they are fetched.
  Footage says its licence in free words: one that names a licence is held to
  the policy, the film's own material with none said is the film's, and what
  cannot be told is not admitted. By default every file is answered and says
  whether it is admitted and why not; `onlyAllowed` leaves the others out.
- **The runtime is ONNX Runtime's Node binding**, `onnxruntime-node` 1.23.2:
  MIT, prebuilt for the five systems the engine is packaged for, no Python.
  1.23.2 and not a later one because the later packages looked at (1.31.1)
  carry no build for a Mac with an Intel processor. It is a dependency, since
  a packaged engine has no `npm` to add it with; it carries every system's
  build (250 MB), so `tools/package-engine.mjs` leaves out the others: 32 MB
  stay on Linux x64, 60 on Windows x64, 35 to 39 on a Mac. Its install script,
  which fetches GPU libraries, does not run under Bun and is not needed.
- **The model is SigLIP 2, ViT-B/16 at 224 px** (`siglip2-base-patch16-224`,
  768 numbers), as exported to ONNX by `onnx-community`. Its authors
  ([arXiv 2502.14786](https://arxiv.org/abs/2502.14786)) train it on many
  languages and measure retrieval on Crossmodal-3600, whose 36 languages
  include Italian; the weights are published as Apache-2.0, commercial use
  included (read second-hand, see below: the installer writes down and prints
  the licence the host states). The picture half is kept whole (float32, 372 MB), the text half in 8 bits
  (about 280 MB of 1.1 GB), with a tokenizer of some 35 MB: about 700 MB.
  Others looked at: the original CLIP reads English only; Jina CLIP v2 reads
  many languages and its weights are CC BY-NC, not for commercial use.
- **Installed by a person, never fetched silently**: `sergio meaning install`.
  It checks each file against the size and SHA-256 the host gives for a fixed
  revision and writes them down, in `~/.cache/sergio/models/` or
  `SERGIO_MODELS_DIR`: outside the engine's folder, which an update replaces.
  Until then the engine works as before, the tools say what is missing and how
  to install it, and `doctor` shows it.
- **`sergio meaning measure <folder> --queries=<file>`** answers whether it
  finds what a person means: the best of a folder for each description, with
  the times.

## What was measured and what was not

The host of the weights could not be reached from where this was written, so
**the real weights have not been run**. Not known: how well it finds, in
Italian or in English, what the 8-bit text half costs, whether the export's
files answer under the names the embedder expects (`pixel_values` or
`input_ids` in, `pooler_output` out), and whether the host answers the installer
as it expects. The sizes are the parameters' count, not files weighed.

What was run is the embedder itself, on a graph of the same shape (ViT-B/16,
twelve layers and one standing for its pooling head, 64 tokens of text) with
random weights in float32, on 4 cores of a 2.1 GHz Xeon: about 230 ms for a
1080p JPEG, reading it included, about 200 in groups of four, 1.2 s for the
first with the loading; about 50 ms a description, 0.7 s for the first; 1.6 GB
of memory with both halves loaded, let go after five idle minutes. Two hundred
clips of a dozen frames are some eight minutes, once.

## Left open

- **An episode has no footage log.** `footage/` and its catalog exist only for
  films, so what was shot for an episode, and anything in its folders without
  a record (a picture it generated, a file a person copied in), is not indexed
  and not found: only its media held with a record are. An episode lacks the
  tool that brings footage in, and with it the contact sheet, the cuts, the
  tags and notes an answer would show, and an origin other than stock.
- **The revision is not pinned in the code**, as the voice's is: nobody has
  yet run one to pin. After the first real measure, `installModel`'s default
  becomes that commit and its hashes.
- **An archive search's candidates are not indexed.** Ordering
  `pva_search_media`'s answers by their previews needs those previews fetched,
  and not every provider declares a list of hosts (`downloadHosts`) for a guarded
  fetch to hold them to; previews often come from another host than the files.
  It is a cache of its own, apart from any film's index.
- **Held media are verified by reading them** (`findLocalMedia`), so a refresh
  reads every held file once even when none is embedded. A question checks
  that a held file and its record are there, not its bytes again;
  `pva_reuse_local_media` verifies them before copying.
- **Files are answered from this machine's index only.** Nothing refreshes it
  on its own: an answer says how many of the footage log it does not have.
- Sound, faces, speech and films used as references are not indexed.
