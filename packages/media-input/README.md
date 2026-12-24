# @av/media-input

How a media file somebody named is opened with FFmpeg and FFprobe: that file,
and nothing it names.

```ts
import { fileInput, refusedAsList } from "@av/media-input";

const args = ["-v", "error", "-show_entries", "format=duration", "-of", "json", ...fileInput(file)];
const run = spawnSync("ffprobe", args, { encoding: "utf8" });
if (run.status !== 0) throw new Error(refusedAsList(run.stderr) ?? "it cannot be read");
```

FFmpeg follows a playlist (HLS, DASH, a concat script) to every file it lists,
and a name that is an address to the network. `fileInput` says to the program
what it may open:

- **files**, by `-protocol_whitelist file,crypto,data`;
- **media that is whole in one file**, by `-format_whitelist`: video, sound,
  pictures and subtitles (`SELF_CONTAINED_FORMATS`). A list is refused before
  anything it names is looked at, whatever its own name says it is.

And it opens **the file of exactly that name**. FFmpeg reads `%02d` and `*` in a
picture's name as a pattern, and opens each file it matches; here a name is a
name. A picture under such a name is opened as what its first bytes say it is,
whatever its extension: `photo [1].jpg` may be a PNG. A name with a pattern in it
that no file has is refused (`NotAFileError`).
`regularFile(file)` refuses, the same way, a folder, a pipe or a device: for a
file somebody names, which no program is to wait on.

What it returns goes right after what else is said of the input (`-ss`,
`-loop`), once for each input.

```ts
import { listOfFiles } from "@av/media-input";

// Several, one after the other: a list this program writes, of files it was given.
const list = listOfFiles(files);
writeFileSync("joined.txt", list.text);
spawnSync("ffmpeg", [...list.input("joined.txt"), "-c", "copy", "joined.mp4"]);
```

Each file of the list is opened as `fileInput` opens one, so a list among them
is not followed. For sounds and clips; FFmpeg 5 or later.

`openedAlone(args, files)` opens so the inputs of a command built before.
`withoutWhitelists(args)` is a command without these options, to name a cache
by, or to record. `refusedAsList` turns the refusal into a sentence.

It starts no program and has no dependency. `fileInput` needs FFmpeg 2.5 or
later. A numbered sequence a program made itself is not opened by this package,
and where a file is, is not its to hold.
