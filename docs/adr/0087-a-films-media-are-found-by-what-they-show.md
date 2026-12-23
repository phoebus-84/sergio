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
  which holds its weights' hash, and refuses another. Each row and each
  vector has a CRC-32, checked when it is read: changed bytes are said to be
  damage, and the index is made again. It costs some 40 ms in 50 000 vectors.
- **"Like this one" weighs every file**, not the nearest few, so what it
  answers does not depend on how many copies there are, and a near-copy of one
  answered (a cosine of 0.98, not yet tried on the real model) comes only when
  nothing else is left. Twenty answers take 0.4 s among 5 000 clips and 4 s
  among 50 000 stills.
- **Exact search, no approximate index.** 50 000 vectors of 768 numbers (over
  4 000 clips at a dozen each) are answered in about 180 ms on 4 cores of a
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
- **A file is known by its size and time, then by its bytes.** The index keeps
  what they were when a file was read. A question does not answer a file that
  is not there or whose size or time is another; a refresh hashes that one and
  reads it again if its bytes changed, from the file itself, since its proxy,
  sheet and cuts are of the old ones. Bytes changed under the same size and
  time are not seen: seeing them would cost a hash of all footage each time.
- **Read and written by where a path resolves**, by the guard the studio's
  writers ask: a log entry that leads out of the film is not read (footage the
  log says is linked excepted). The index's own folder is the engine's
  ([ADR-0088](0088-what-a-tool-makes-is-in-the-history-like-an-edit.md)): a
  link at any name of it is refused wherever it leads, each time it is used.
  Nothing in it is a unit's file, so none of it is in a history: it is a cache,
  made again from the files at no cost, and
  `WRITES_UNJOURNALED` says so of `pva_index_media_meaning`.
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
  1.23.2 and not a later one because the later package looked at (1.31.1)
  carries no build for a Mac with an Intel processor.
- **It is no dependency: `sergio meaning install` fetches it**, from the npm
  registry, beside the model, and it is loaded at its first use. Its package
  holds the builds of six systems: as a dependency it added 247 MB to
  everyone's `bun install` and 32 to 60 MB to each engine package. The version
  and the registry's SHA-512 are in `packages/media-index/runtime-pins.json`,
  held to as the lockfile holds a dependency, and changed there by hand: no
  tool that updates dependencies sees them. Only this system's build is
  unpacked (32 MB on Linux x64, after a download of 97), and none of its
  install scripts runs. **Who never uses this pays 1.3 MB**, unpacked,
  in an install as in an engine package (measured in one built for Linux x64,
  which starts and lists its tools without the runtime): the package, a
  tokenizer in JavaScript and the tools.
- **The model works in a child process.** ONNX Runtime is native code: it
  loads and runs without giving its thread back (1.3 s at a time in an index),
  it cannot be interrupted there, and it keeps memory it took. Threads of the
  same process were tried first and are not enough: a thread ended for being
  idle could not load the runtime again, and one ended while the runtime
  worked took the whole process down, a gateway and its other runs with it.
  So nothing native is loaded in the process that asks. One child holds both
  halves, started at the first need, killed after five idle minutes, when it
  has not answered for two, and with its parent, however that ends: it looks
  for it twice a second from a thread with no native code. Who waits is told
  (`runtime-failed`), and the next need starts another. It is handed the few
  names of the environment a runtime needs and none of the parent's keys.
  Pictures and vectors cross as bytes: 0.3 ms there and back for four
  pictures, 45 as JSON. They cross pipes in frames of our own, not Node's
  channel between processes, which throws past any handler at a broken
  frame; what the child says that is no answer of its ends the child.
- **What asks gives its thread back too**, every few milliseconds, as it reads
  and ranks, and as it verifies held files, which are hashed as they are read.
  It stays in the asking process: it is JavaScript and file reads, and it goes
  by the studio's own guards and records, which the model's process does not
  know. Holding the thread at most, at 1 500 and 10 000 held files: a find
  7 and 21 ms (89 and 611 in one go), an index 6 and 19 (653 and 5 357), and one where all 10 000 had moved 15 (300)
  (`studio/agent/bench/meaning-stall.mts`).
- **A person finds and indexes through the gateway**
  ([ADR-0085](0085-the-gateway-runs-the-agents-tools-for-the-operator.md)).
  The four tools are on its list: they build no command, use an id only to
  look it up in the index, and hold the gateway no longer than that; the index
  writes in the project's `.cache` alone. A search in a scene is asked with
  `forScene`, since `scene` names the unit that asks.
- **The model is SigLIP 2, ViT-B/16 at 224 px** (`siglip2-base-patch16-224`,
  768 numbers), as exported to ONNX by `onnx-community`. Its authors
  ([arXiv 2502.14786](https://arxiv.org/abs/2502.14786)) train it on many
  languages and measure retrieval on Crossmodal-3600, whose 36 languages
  include Italian; the weights are published as Apache-2.0, commercial use
  included (read second-hand, see below). The picture half is kept whole (float32, 372 MB), the text half in 8 bits
  (about 280 MB of 1.1 GB), with a tokenizer of some 35 MB: about 700 MB.
  Others looked at: the original CLIP reads English only; Jina CLIP v2 reads
  many languages and its weights are CC BY-NC, not for commercial use.
- **Installed by a person, never fetched silently**: `sergio meaning install`,
  in `~/.cache/sergio/models/` or `SERGIO_MODELS_DIR`: outside the engine's
  folder, which an update replaces. It refuses a model whose licence, as the
  host tags it, is not `apache-2.0`, or is not said. It holds each file to the
  revision and the SHA-256 of `packages/media-index/model-pins.json` once that
  file has some. It is empty today: until then the hashes are the host's own
  and prove only that the files arrived whole, and the command prints the
  revision and the hashes it got as that file holds them.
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
random weights in float32, on 4 cores of a 2.1 GHz Xeon, in its own process:
0.7 s for the first description, about 40 ms for the next; 1 to 1.5 s for the
first four 1080p JPEGs, reading them included, then some 100 ms each. The
child takes 530 MB with the text half and 1.1 GB with both, all given back
when it ends; the process that asks grew from 49 to 60 MB and stayed there
over forty reopenings. Two hundred
clips of a dozen frames are some four to eight minutes, once.

## Left open

- **CI does not run the real runtime.** An install does not bring it. The
  tests that kill the model's process, in the middle of a run and of its
  opening, at its time limit and with its parent, run there on a stand-in in
  JavaScript, and on the real one only with `SERGIO_ONNXRUNTIME` naming an
  installed one: to be run by hand when its version changes. They were run on
  Linux x64. On macOS and Windows neither the runtime nor how a child goes
  with a killed parent was run.
- **An episode has no footage log.** `footage/` and its catalog exist only for
  films, so what was shot for an episode, and anything in its folders without
  a record (a picture it generated, a file a person copied in), is not indexed
  and not found: only its media held with a record are. An episode lacks the
  tool that brings footage in, and with it the contact sheet, the cuts, the
  tags and notes an answer would show, and an origin other than stock.
- **The model's revision and hashes are not chosen**: nobody has yet run one.
  After the first real measure, what the installer printed is committed in
  `model-pins.json`.
- **An archive search's candidates are not indexed.** Ordering
  `pva_search_media`'s answers by their previews needs those previews fetched,
  and not every provider declares a list of hosts (`downloadHosts`) for a guarded
  fetch to hold them to; previews often come from another host than the files.
  It is a cache of its own, apart from any film's index.
- **Held media are verified by reading them** (`findLocalMedia`), so a refresh
  reads every held file once even when none is embedded. A question checks
  that a held file is there with the size and time it had, not its bytes;
  `pva_reuse_local_media` verifies them before copying.
- **Files are answered from this machine's index only.** Nothing refreshes it
  on its own: an answer says how many files there it does not have as they are.
- Sound, faces, speech and films used as references are not indexed.
