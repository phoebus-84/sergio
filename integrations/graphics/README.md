# graphics

`pva_render_graphics`: a title card, an overlay, a lower third or an end card
as a PNG in the unit's `artifacts/graphics/`, drawn with FFmpeg's `drawtext`.
It needs `ffmpeg` on PATH.

The first integration moved onto the interface of
[ADR-0074](../../docs/adr/0074-an-integration-describes-itself-and-is-handed-the-studios-services.md),
unchanged: it was in `studio/agent/src/capability-tools.ts`. It uses one
service, the unit (`services.unit.of`). It does not use `@av/graphics`, the
renderer package, yet; `pva_capability_status` still reports
`graphics-rendering` as not wired.
