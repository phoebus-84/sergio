# ADR-0066: A library's pipelines are read from its `pipelines/` folders, nearest first

## Status

Proposed; accepted when the change that implements it (#253) is merged. Decides no
more than what the code now does. Builds on
[ADR-0050](0050-a-film-is-produced-at-three-levels.md) for a film's levels.

## Context

A unit's pipeline is a manifest with a `pipeline.id`: one of the built-in pipelines,
or one a library defines itself. To find a library's own, the loader was given the
library's root and read all of it at every status reading: every folder of every
unit, every YAML file in them parsed to see whether it was a pipeline (#253). One
reading cost as much as the library was large (96 ms a reading for a film of 100
units, against 6 ms now), and the publisher reads a unit every 10 s.

It also meant a manifest anywhere in the library was a pipeline every unit saw: one
left in an episode's own folder, in a sibling series, or a loose YAML with a
`pipeline.id`, and when two declared one id, the last one read won, in the order the
folders happened to be listed.

## Decision

**A library's pipelines are read from its `pipelines/` folders only, and the nearest
declaration of an id wins.**

For a unit, these folders are read, farthest first, each one's declarations
replacing the ones before (a folder is read with what is under it):

| Unit | Folders, farthest first |
|---|---|
| none named (a pipeline asked for by id alone) | built-in · `library/pipelines/` |
| an episode | built-in · `library/pipelines/` · `<channel>/pipelines/` · `<channel>/series/<series>/pipelines/` |
| a film | built-in · `library/pipelines/` · `<film>/pipelines/` |
| a scene, or one of its shots | built-in · `library/pipelines/` · `<film>/pipelines/` · `<film>/scenes/<scene>/pipelines/` |
| a project that is not in the library | built-in · `library/pipelines/` |

So a library's pipeline overrides a built-in of the same id, a channel's or a film's
overrides the library's, and a series' or a scene's overrides those. Nothing is kept
between readings: a manifest edited is read at the next one.

**No longer found:** a manifest outside every `pipelines/` folder: in an episode's,
a shot's or a scene's own folder, or a loose YAML with a `pipeline.id` elsewhere in
the library. And, for the units of other series, one in a series' or a scene's
`pipelines/`: it is read for that series' or scene's units only, where before every
unit of the library saw it.

A library made before may hold either, and a unit would read "pipeline not found",
or the built-in of the same id. So the gateway, once at its start, and `vpr
validate` (`library`, and beside `pipeline`) walk the library and name **each
manifest outside every `pipelines/` folder**, counted as the loader counted one (a
`pipeline.id` that meets the pipeline schema), with the `pipelines/` folder nearest
to it to move it to. The walk cannot name the other kind: a manifest in one series'
`pipelines/` is where it belongs for that series, and nothing in the library says
which other series' units ran it before; such a unit says only "pipeline not
found" (or reads the built-in), and the manifest is moved up to its channel's or the
library's `pipelines/` by hand. The walk is never made at a status reading (about
75 ms for the same 100 units).

Which pipeline a unit runs (`pipeline.yaml`'s `pipeline:`, `scenes:`, `shots:`,
ADR-0050) is unchanged: this record says only where the manifest of that id is
found.

## Consequences

- A library keeps its pipelines in `pipelines/` folders (docs/workspace.md shows
  them at each level). A pipeline meant for one series lives in that series'.
- A status reading costs the same however many units a library holds.
- A new level that reads pipelines, or a folder other than `pipelines/`, amends this
  record and `libraryPipelineFolders` (`studio/runtime/src/pipeline/fs-loader.ts`).
- Not decided here: a channel-level declaration of which pipeline its series use,
  and caching manifests between readings.
