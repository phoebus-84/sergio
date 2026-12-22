# ADR-0086: A picture says what made it, a person chooses with what, and a cost can be asked first

## Status

Proposed; accepted when the change that implements it is merged.
Builds on [ADR-0021](0021-generated-media-is-immutable-and-not-auto-committed.md)
(what is generated is kept in the workspace),
[ADR-0055](0055-comfyui-is-a-generic-local-generation-backend.md) (ComfyUI is
its own tool) and
[ADR-0074](0074-an-integration-describes-itself-and-is-handed-the-studios-services.md)
(an integration's price goes with its description). Supersedes nothing.

## Context

A person generates from the application with the tools the agent uses: every
picture by hand, or none, or the agent's own, corrected and made again. Three
things were missing.

- A generated clip, a line of speech, a piece of music and a ComfyUI output
  each have a record beside them. A picture made by `pva_generate_image` had
  none: its prompt was lost with the conversation.
- The provider and model came from `pipeline.yaml` alone, and the shape was
  16:9 in the code. Trying another model meant changing the series.
- The price of a call was known only to the call, when it reserved it.

## Decision

**Each picture has a record beside it**, `assets/images/<sceneId>.provenance.json`,
named as a clip's is and shaped by the contract `ImageProvenance`: the tool,
the provider and model, the prompt as sent and as the provider revised it, the
shape, the seed, the references by path and hash, what else was sent, the cost
and its basis, and the picture's own hash. Provider, model, shape and
references are written in the tool's own words, so that a record can be read,
corrected and asked again. It describes the picture that is there now; what was
there before is the history's business.

A picture with no record stays valid. `pva_check_provenance` checks the
records there are. A picture changed since it was generated is reported there
and stops no render: the check that stops one is about licences, and a person
may retouch their own picture.

**A call may choose the provider, the model, the shape and the seed of one
picture.** Without them the request is the one it was. What a provider cannot
honour is refused with a sentence before anything is spent, never dropped. For
a fal model the studio has no profile of, a shape or a seed is refused too:
nothing here can say it would be heard. Pictures through ComfyUI stay with
`pva_comfyui_run`, whose workflows have inputs of their own.

**`pva_estimate_cost` answers what a call would reserve**, for a tool's name
and its parameters: an amount, nothing, or not known with the reason. It
reserves nothing, writes nothing and calls no provider. It has no price of its
own. A paid tool takes the call it hands to the ledger from a function of its
parameters, and the estimate calls the same function; an integration's tool
gives it as `price`. A test runs each priced tool and compares its reservation
with the estimate.

Every tool written here is in one of three tables (priced, not known, free),
and a test fails on one that is in none. A tool nobody has classed is answered
"not known", never "nothing".

**A cancelled call stops waiting.** `withSpend` gains an ending for it,
`cancelled()`: the reservation is released and the ledger says it was
cancelled. A picture given up while fal draws it uses it. One given up while
the finished picture comes down is settled at its price, because fal had made
it. Local speech stops waiting too, and has nothing to release.

## Alternatives considered

- **A dry run of each tool.** Every paid tool would carry a branch that must
  stop just before the spend, and one that forgets spends.
- **A table of prices beside the estimate.** It is right until a tool's price
  changes and the table does not.
- **Settling a cancelled picture at its estimate**, as a clip is today. It
  never undercounts. It also leaves a person paying, on their own ledger, for
  every picture they stopped, whether or not fal billed it. The message says
  that fal may still bill it.
- **Dropping an input a provider cannot honour, with a warning.** The person
  chose it; a picture made without it is not the one they asked for, and it
  was paid for.

## Consequences

- The application can draw its panel from the tool's schema, fill it from the
  record, and show the price before the button is pressed.
- A paid tool's price is one exported function. Adding a paid tool means
  naming it in the table, and adding any tool means classing it.
- A budget can undercount a cancelled picture that fal finished and billed.
- An estimate is only as good as the price in the model's profile, which is
  also what the budget is held to.
- Making a scene's picture again with a provider of another format leaves two
  files of one name (`s1.jpg`, `s1.png`). The answer names the one left behind;
  removing it is not this decision's.

## Left open

- **Any fal model for video, sound and speech.** Each of these tools holds a
  fixed fal endpoint: MiniMax H3 (a choice of two), FLUX 3 Max, Wan 2.2 turbo
  and the avatar's lip-sync. None reaches fal for speech, music or sound.
  `@av/fal-media`'s client accepts only endpoints it has a profile of, and a
  profile holds the parameters, the checks and the price. A free choice needs
  the endpoint's inputs read from fal at run time (fal documents one schema per
  endpoint) to know which take a first frame, a length or a resolution, and to
  draw a panel from them; its price asked of fal, as FLUX 3 Max does, or the
  call refused under a budget; and an output of any kind placed by its type.
- What FLUX 3 Max and World Labs would cost is "not known": the first is asked
  of fal, the second is worked out from the set.
- A clip cancelled while fal works is still settled at its estimate.
