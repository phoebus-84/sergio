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
  pictures and subtitles (`SELF_CONTAINED_FORMATS`). A playlist is refused before
  anything it names is looked at.

`ONLY_THIS_FILE` is the options alone. They are an input's: right before its
`-i`, once for each. `refusedAsList` turns the refusal into a sentence.

It starts no program and has no dependency. It needs FFmpeg 2.5 or later. A file
whose name has `%d` in it is read by FFmpeg as a sequence of pictures of its own
folder: that is not held here, nor is where the file is.
