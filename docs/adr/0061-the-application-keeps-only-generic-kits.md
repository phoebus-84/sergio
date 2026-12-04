# ADR-0061: The application keeps only generic kits

## Status

Accepted. Implemented:
- the 16:9 lesson format's kits have left the composer: its stage (`room`, `panel`, `warp`, `cover`, `chapter-opener`, `block-title`, `figure-title`, `verse-bar`, `progress`, `summary`, `monitor-wall`), its teaching tools (`text-stack`, `timeline`, `story-fx`, `word-tracks`, `interlinear`, `merge`, `cards`, `stack`, `oxymoron`, `simile`, `syllables`, `rhymes`) and its character (`interprete` 1.1.0 and 1.2.0);
- the library modules only they used (`lesson-stage`, `lesson-tools`, `interprete`), their previews, samples and tests;
- the composer's lock test names them as retired, the only versions besides those moved out (ADR-0044) allowed to leave the lock.

## Context

ADR-0044 took one channel's short format out of the application: its compilers, validators and the kits only its short drew with. The same channel's 16:9 lesson format stayed: twenty-six kit versions drawn for `youtube-1920x1080`, made channel-neutral by taking a theme's `look` (ADR-0040), but still one format's — a lesson with a stage, a guide on it, and a tool for each rhetorical figure and for metre. They entered the composer on 2026-10-08, the day before a channel could carry kits in its library (ADR-0042), and were never moved.

On 2026-12-04 no episode in the operator's library drew with any of them: the format's episodes are archived and need not render again. ADR-0059 added a twenty-seventh version, `interprete@1.2.0`, so that the face timeline had a vector figure to draw on; a channel's character, in the application.

The operator's rule (2026-10-09, ADR-0044) is that the application knows nothing of a channel. A format made neutral by a theme is still a format: what a series tells, and in what shape, is the series' business.

## Decision

**The composer's kits are generic primitives; a format's kits live in its library.**
- **What stays.** `still`, `clip`, `captions` (1.0.0, 1.1.0) and `brand-mark@2.0.0`: a picture, a clip, a block of text, a channel's mark from its theme. And the frozen library modules a library kit draws with (ADR-0043): `fonts`, `font-metrics`, `look`, `stage-math`, `stage-props`.
- **What goes.** Every kit and library module of the lesson format, without a copy in any library: its episodes are archived, and a channel that wants the lesson again makes its own kits from the history of this repository, sealed in its library (ADR-0042).
- **The face.** `@av/face` stays: it is data any form draws. A vector figure that speaks is a channel's own kit, taking `kitFace(track, fps, from)` as a prop; Blender still draws the face on a rigged head.
- **The test.** A kit enters the application only if it would serve a channel that does not exist yet without its name, its format or its characters. Otherwise it is sealed in a library.

## Consequences

- **The format's timelines no longer render.** A timeline naming one of the retired versions is refused (`unknown-kit`). The videos already rendered stay.
- **A released version can leave the application.** The rule that a released version never changes holds; that it is always available does not, for a format the application gave up. The lock test lists each retired version by name, so none leaves by accident.
- **The channel theme contract still describes the lesson's rooms, characters and panel** (`rooms`, `characters`, `layout.panel`), now with no application kit to check them against. They are data a library compiler reads; whether they belong in the contract is a decision of its own.
- **The composer's preview bundle is smaller**, and the catalog the agent reads lists five kit versions instead of thirty-one.
