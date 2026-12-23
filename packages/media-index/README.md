# @av/media-index

Pictures and moments of video found by what they show: an index of vectors on
disk, and a model that turns pictures and words into vectors of one space on
this machine's CPU.

It knows nothing about episodes, films or any studio.

```ts
import { MediaIndex, siglipEmbedder } from "@av/media-index";

const embedder = siglipEmbedder();              // the installed model; refused as `model-missing` when there is none
const index = MediaIndex.open("index", embedder);

const [vector] = await embedder.pictures(["rain.jpg"]);
await index.write({ put: [{ id: "rain", stamp: "sha256:…", words: "street, night", moments: [{ at: null, vector }] }] });

await index.byDescription("una figura sola sotto la pioggia", { limit: 5, wordsWeight: 0.25 });
await index.like("rain", { limit: 5, diversity: 0.5 });
await index.mostDifferent(["rain", "sun", "snow"], 2);
```

## The three questions

An item is a picture (one vector) or a clip (one per moment, each with its
instant). Whatever is asked, an item is answered once, with the moment that
matched best.

- **By description**: nearest first, by cosine. `wordsWeight` blends in the
  item's own words: the cosines, spread over 0 to 1 between the lowest and the
  highest of what was searched, count for 1 - w, and the share of the
  description the words say (whole words, a rare one for more) for w. At 0 the
  score is the cosine itself.
- **Like this one**: maximal marginal relevance over every item admitted.
  `diversity` 0 is simply the nearest; higher, what repeats an answer already
  chosen comes later, and a near-copy of one (a cosine of 0.98) last of all. `at` starts from one moment of a clip.
- **The most different**: the two farthest apart of the list, then each time
  the one farthest from all that are kept.

`ids` and `where` say what may be answered; what they leave out is not even
read.

## On disk

`index.json` counts how much of `rows.<n>.jsonl` and `vectors.<n>.f32`
(normalised float32) is committed. A write appends to both and then replaces
`index.json` in one rename: a crash before that leaves the index as it was.
One writer at a time, across processes, and a writer that was killed holds
nobody up; readers wait for nobody. Rows and vectors carry a CRC-32, checked
when they are read. Vectors that
were replaced are let go when they are more than the living.

An index is derived data. It says the model and dimension it was built with
and refuses another (`other-model`); one that is not whole is refused too
(`damaged`). In both cases `MediaIndex.remove(dir)` and build it again.

`node bench/scale.mjs` (after a build) measures it. On 4 cores of a 2.1 GHz
Xeon, 50 000 vectors of 768 numbers in 5 000 clips: 155 MB on disk, opened in
11 ms, a description answered in about 180 ms and like-this-one in about
370 ms, reading the vectors a few at a time (some 20 MB of memory).

## The model

SigLIP 2, ViT-B/16 at 224 px (Google, Apache-2.0), exported to ONNX and run by
ONNX Runtime's Node binding: no Python, no provider, no network. Neither is a
dependency: both are fetched on request. It runs in a child process that is
started at the first need and killed when idle, late or left without its
parent: nothing native is loaded in the process that asks. FFmpeg, on
the PATH or at `FFMPEG_PATH`, reads the pictures. Why this one:
[ADR-0087](https://github.com/phoebus-84/sergio/blob/main/docs/adr/0087-a-films-media-are-found-by-what-they-show.md).

`installRuntime()` and `installModel()` download them, and are never called by
anything else here. The runtime is held to the version and hash of
`runtime-pins.json`, and only this system's build is unpacked. The model is
refused unless the host tags it `apache-2.0`, and held to the revision and
SHA-256s of `model-pins.json` once that file has some; until then to those the
host gives. Each is put in place in one rename, in `~/.cache/sergio/models/` or
`SERGIO_MODELS_DIR`.

`SERGIO_ONNXRUNTIME=<the runtime's folder> npm test` runs the embedder's tests
on the real runtime too. CI has none: run it when the runtime's version changes.

Any other model fits behind the `Embedder` interface: `pictures(files)` and
`text(texts)` to vectors, and a `model` name that changes when the weights do.
