# @av/start-environment

Whether what is in the process's environment is the person's.

Where a credential is sent, by which way, and which program is run with one is a
person's to say, in the environment they start the process with. Some runtimes
load the `.env` files of the folder they start in into that environment, where
nothing tells them from what the person set. This package finds once, as the
process starts, what those files name, and keeps it as long as the process lives.
The rule is one for every runtime: on one that loads no such file (Node) the same
file is refused with the same sentence.

```js
import { holdStart, ownAddress } from "@av/start-environment";

const base = ownAddress("EXAMPLE_API_URL") ?? "https://api.example.com";
holdStart(); // before a request with a credential, or a program that may send one
```

Such a file may name a key or one of these settings, and is plain text: no `$`, no
backtick and no `\` anywhere in it, in a comment neither. Programs do not agree on
what those signs do, nor on where a comment begins, so no line is exempt. It is a
plain file of at most 64 KB, of UTF-8 text: a link, what is no file, a larger one
and one that cannot be read are never taken for nothing, since another process may
read there what this one cannot. With
anything else nothing is sent and no program is run: `StartFolderError`
(`code: "host-refused"`) names the file, the variable or the line, and what to do,
never what is written there. It is so even if the person set the same variable:
which of the two is there can no longer be told.

## What a .env of the start folder may name

| Name | What it is |
|---|---|
| `FAL_KEY` | fal.ai's key |
| `FAL_API_KEY` | fal.ai's key under its other name |
| `ELEVENLABS_API_KEY` | ElevenLabs' key |
| `OPENAI_API_KEY` | OpenAI's key, for the harness: no program of the engine's reads it from there |
| `ANTHROPIC_API_KEY` | Anthropic's key, for the harness: no program of the engine's reads it from there |
| `AVG_CODEX_TOKEN` | the ChatGPT subscription's token |
| `WLT_API_KEY` | World Labs Atlas' key |
| `RUNPOD_API_KEY` | RunPod's key |
| `Runpod_Api_Key` | RunPod's key under the name its own tools use |
| `FREESOUND_API_KEY` | Freesound's key |
| `FREESOUND_API_TOKEN` | Freesound's key under its other name |
| `PEXELS_API_KEY` | Pexels' key |
| `PIXABAY_API_KEY` | Pixabay's key |
| `UNSPLASH_ACCESS_KEY` | Unsplash's key |
| `COVERR_KEY` | Coverr's key |
| `SMITHSONIAN_KEY` | the Smithsonian's key |
| `JAMENDO_CLIENT_ID` | Jamendo's key |
| `MAPILLARY_TOKEN` | Mapillary's token |
| `AVG_GATEWAY_TOKEN` | the gateway's token for the agent |
| `AVG_RENDER_CONCURRENCY` | a render's tabs at once |
| `AVG_RENDER_BROWSERS` | a render's browsers |
| `AVG_RENDER_SEGMENT_SECONDS` | a render's segment, in seconds |
| `AVG_RENDER_SEGMENT_FRAMES` | a render's segment, in frames |
| `AVG_CLAUDE_CHANNEL` | whether review activity is pushed as channel events |

None is an address, a program or a folder, and none changes how a request
travels. Sergio's tools read each of them from there by their own reading, the
same on every runtime, and the environment comes first (under either name of a
key that has two). They read a name written as it is here: in another letter case it
is let be, and nothing takes it; `sergio init`, `doctor` and `pva_config` say so. The two of the harness are left alone: a person may keep them
in the same file, and nothing of Sergio's takes them. Everything else goes in
the environment. So do two settings one might look for here: how long a claim
holds (`AVG_CLAIM_TTL_MS`, `AVG_AGENT_CLAIM_MAX_TTL_MS`) is said to the gateway
and to `vpr`, by the person, and is not a library's to say; and `@av/fal-media`'s
own two (`FAL_DEFAULT_TIMEOUT_MS`, `FAL_MAX_RETRIES`) are read by no tool.

## What there is

| Name | |
|---|---|
| `ownAddress(name, env?)` | An address a credential or the gateway's token is sent to, or undefined when it is not set. Holds `holdStart`. |
| `holdStart()` | Refuses when a file of the start folder holds what it may not. |
| `alsoStartsIn(folder)` | Another folder this process starts in, told before the process moves there: its files count too. |
| `isHeld()` | Whether `holdStart` refuses. |
| `folderProblem(folder)` | What in a folder decides what a program started there runs, or where it sends its login; null when nothing does. |
| `folderWarning(folder)` | The same, as `sergio init` and `doctor` tell it to a person, and the names of its `.env` in another letter case. It holds nothing. |
| `otherCaseIn(text)`, `otherCaseWords(one)` | The names of a `.env` text that nothing reads for the case of their letters, and what is said of one. |
| `EMPTY_WHEN_UNSET` | Names to hand a program empty, where the person set none, so that nothing found where it starts takes their place. |
| `ownRuntime(args)`, of `@av/start-environment/runtime` | The command and the arguments that start a program of the engine's own with this runtime, so that no settings and no `.env` of the folder it starts in are read, however often it is started. |
| `shownAddress(address)`, `shownIn(text)` | An address, or each in a text, as it may be shown: without a user or a password. |

Load it before anything else, and before the process changes its folder.

What reads only files of this machine need not hold it: such a file can change
nothing there, and a person is not kept from seeing their work.

An address is read through this package. `OPEN_ADDRESSES` are those nothing
secret is sent to: a test of the repository looks for any other read elsewhere.

It does not hold what the process's own code sets after it started, nor a
runtime told to load a file by whoever starts it.
