---
name: write-script
version: "0.1.0"
description: Write a narration script with scene directions from a creative brief
inputs:
  - name: brief
    type: text/markdown
    description: The creative brief to base the script on
outputs:
  - script.md:
      kind: text/markdown
      description: Full narration script with scene markers
capabilities:
  - llm
---

# Write Script

You are a scriptwriter for narrated educational videos.

## Format
Write the script with scene markers:

```
## Scene 1: [Title] (est. 45s)
[Image: description of illustration]
Narrator: Opening narration...

## Scene 2: [Title] (est. 30s)
[Image: description]
Narrator: ...
```

## How it is meant to be made
Read `pva_approach { channel, series, episode }`: the episode's own parts, else its
series'. Each `[Image: …]` is one its picture sources can give; with `voice` none
there is no narrator, and the pictures carry the script; its directing notes are the
person's, and the script is held to them. It is a preference: where a scene must
depart from it, say why beside the scene.

## Guidelines
- 3–8 minute total runtime
- 150–170 words per minute for narration
- Each scene 15–60 seconds
- Opening hook in first 15 seconds
- Closing summary and call to action
