# ADR-0061: The application keeps only generic kits

## Status

Accepted. Amends [ADR-0040](0040-channel-themes-carry-the-look-as-data) (its neutral lesson-stage kits are retired), [ADR-0043](0043-the-toolbox-for-library-code) (three of the composer's library modules are removed) and [ADR-0059](0059-a-drawn-face-moved-by-one-face-timeline) (the application ships no vector figure). Implemented:
- the 16:9 lesson format's twenty-six kit versions have left the composer: its stage (`room`, `panel` 1.0.0 and 1.1.0, `warp`, `cover`, `chapter-opener`, `block-title`, `figure-title`, `verse-bar`, `progress`, `summary`, `monitor-wall`), its teaching tools (`text-stack`, `timeline`, `story-fx`, `word-tracks`, `interlinear`, `merge`, `cards`, `stack`, `oxymoron`, `simile`, `syllables`, `rhymes`) and its character (`interprete` 1.1.0 and 1.2.0);
- the library modules `lesson-stage`, `lesson-tools` and `interprete` are removed too, although a library kit could import them (see Consequences); so are the kits' previews, samples and tests;
- the composer's registry lists the retired versions (`RETIRED_KITS`): they are the only versions besides those moved out (ADR-0044) allowed to leave the lock, none may be registered again, and a timeline that names one is told it was retired.

## Context

ADR-0044 took one channel's short format out of the application: its compilers, validators and the kits only its short drew with. The same channel's 16:9 lesson format stayed: twenty-six kit versions drawn for `youtube-1920x1080`, made channel-neutral by taking a theme's `look` (ADR-0040), but still one format's — a lesson with a stage, a guide on it, and a tool for each rhetorical figure and for metre. The first of them entered the composer on 2026-10-08, the day before a channel could carry kits in its library (ADR-0042), and none was moved. The last, `interprete@1.2.0`, came with ADR-0059, so that the face timeline had a vector figure to draw on: a channel's character, in the application.

Before this decision the composer registered thirty-one kit versions: those twenty-six, and five generic ones.

On 2026-12-04 no episode in the operator's library drew with any of them: the format's episodes are archived and need not render again.

The operator's rule (2026-10-09, ADR-0044) is that the application knows nothing of a channel. A format made neutral by a theme is still a format: what a series tells, and in what shape, is the series' business.

## Decision

**The composer's kits are generic primitives; a format's kits live in its library.**
- **What stays.** Five kit versions: `still`, `clip`, `captions` (1.0.0, 1.1.0) and `brand-mark@2.0.0`: a picture, a clip, a block of text, a channel's mark from its theme. And the frozen library modules a library kit draws with (ADR-0043): `fonts`, `font-metrics`, `look`, `stage-math`, `stage-props`.
- **What goes.** The twenty-six kit versions of the lesson format and its three library modules, `lesson-stage`, `lesson-tools` and `interprete`, without a copy in any library: its episodes are archived, and a channel that wants the lesson again makes its own kits from the history of this repository, sealed in its library (ADR-0042). v0.4.2 is the last release that carries them.
- **The face.** `@av/face` stays: it is data any form draws. A vector figure that speaks is a channel's own kit, taking as its `face` prop the frames `kitFace(track, fps, from)` makes in Node, never in the kit (`@av/face` reads files with `node:fs`, and a kit is drawn in a browser); Blender still draws the face on a rigged head.
- **The test.** A kit enters the application only if it would serve a channel that does not exist yet without its name, its format or its characters. Otherwise it is sealed in a library.

## Consequences

- **The format's timelines no longer render.** A timeline naming one of the retired versions is refused (`unknown-kit`); the message says the kit was retired from the application, that v0.4.2 is the last release that carries it, and that a channel that still needs it seals its own copy in its library. The videos already rendered stay.
- **A library kit that imports a removed module no longer loads.** ADR-0043 exported every library module to library kits, and a sealed kit keeps `@av/remotion-composer/kits/lib/…` outside its bundle, so ADR-0043's promise that a sealed kit keeps drawing as it did does not hold for these three: such a kit is refused as `bad-kit` (`Cannot find module`). This was accepted: the archived episodes that drew with them were archived because they were wrong, and are not to render again. A channel that still needs one of the modules copies its file from v0.4.2 into its kit's source, imports the modules that stay by `@av/remotion-composer/kits/lib/<name>/<version>`, and seals a new version of its kit, which then carries the module inside its bundle.
- **A released version can leave the application.** The rule that a released version never changes holds; that it is always available does not, for a format the application gave up. The registry lists each retired version by name, so none leaves the lock by accident, and none is registered again: a timeline archived with one would draw with other code.
- **Nothing makes a kit's face frames yet.** No code of the studio calls `kitFace`, and a series compiler cannot: `template seal` does not resolve `@av/face`'s TypeScript source, and refuses the compiler. A channel's vector figure speaks with a face timeline once a tool or a sealed compiler can make the frames; that is work of its own.
- **The channel theme contract still describes the lesson's rooms, characters and panel** (`rooms`, `characters`, `layout.panel`), now with no application kit to check them against. They are data a library compiler reads; whether they belong in the contract is a decision of its own.
- **The composer's preview bundle is smaller**, and the catalog the agent reads lists five kit versions instead of thirty-one.
