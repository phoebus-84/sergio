# wan

`pva_generate_wan_video`: one still of a unit animated with Wan 2.2 A14B
turbo through fal.ai, a ~5 s clip in the unit's `assets/video/wan/` with a
provenance sidecar. The same image as the end frame (`loop: true`) gives a
closed loop. It costs $0.05, $0.075 or $0.10 a clip by resolution, prices
that live with the profile in `@av/fal-media`.

The first paid integration moved onto the interface of
[ADR-0074](../../docs/adr/0074-an-integration-describes-itself-and-is-handed-the-studios-services.md),
from `studio/agent/src/wan-tools.ts`. It works in a unit with a budget
(`unit: "budgeted"`), declares the key it reads (`FAL_KEY`), and is handed
the rest: its frames are guarded inside the unit (`services.paths`), the
call is reserved at the price of the resolution asked for and settled at
what fal reports (`services.money`). Its tests run on the fake services of
`@av/integration/testing` and a stubbed `fetch`.
