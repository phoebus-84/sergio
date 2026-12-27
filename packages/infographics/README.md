# Remotion Infographic Renderer

A deterministic, local motion-graphics module for technical explainers. It turns a validated JSON production spec into an H.264 infographic video using React and Remotion. It does not call image-generation services or execute repository content.

## Scope

The module owns animated infographic visuals: title cards, comparisons, architecture orbits, command dispatchers, process pipelines, timelines, and end cards. Narration, music mixing, captions, and final delivery remain the video composer's responsibility.

## CLI

```bash
npm install
npm run check
npm run build
node dist/cli.js validate ./spec.json
node dist/cli.js render ./spec.json ./visuals.mp4
```

The render is deterministic for a given spec, package version, and font environment. Specs declare resolution, frame rate, palette, scene templates, scene content, and exact frame durations.

## Input shape

```json
{
  "version": 1,
  "name": "Example",
  "width": 1920,
  "height": 1080,
  "fps": 30,
  "palette": {
    "ink": "#0D0B16",
    "paper": "#FEFBF6",
    "primary": "#423E8E",
    "secondary": "#211F47",
    "accent": "#D77733",
    "muted": "#8A879B"
  },
  "scenes": [
    {
      "id": "s1",
      "template": "title",
      "durationInFrames": 150,
      "eyebrow": "A few words above it",
      "title": "A precise title",
      "subtitle": "A short explanatory line",
      "items": []
    }
  ]
}
```

The words a scene draws are the spec's. These fields of a scene name what some templates show:

| Field | Template | Without it |
|---|---|---|
| `columns`: `["Before", "After"]` | `comparison`: the head of each column | `BEFORE` and `AFTER` |
| `badges`: `["Theirs", "Ours"]` | `comparison`: the mark in each column's corner | the tag of the column's first item, or no mark |
| `center`: `{title, subtitle?}` | `orbit`: the card the items turn around | no card |
| `command`: `{name, args?, usage?, window?, heading?}` | `commands`, and the line under a `timeline`: the program whose commands the items are | the items' labels alone, headed `COMMANDS` |
| `eyebrow` | `title`: the line above the title | no line |

Up to Sergio 0.11.0 these words were fixed in the code, the same for every spec. A spec made then
is drawn as it was once it says them: `bun run doctor` lists the specs of your library that do not,
with the field each scene lacks. The words are in the video already rendered from the spec, and in
`git show v0.11.0:packages/infographics/src/InfographicVideo.tsx`.

In `badges`, keep the tag where a column's first item has one: that is what was drawn. So
`["THEIRS", "OURS"]` where neither has, and `["its tag", "OURS"]` where only the first has.

See `src/schema.ts` for the canonical runtime validation.
