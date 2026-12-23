# ADR-0089: A fal price is a rule written in the model's profile, with the day it was read, and one function reads it

## Status

Proposed; accepted when the change that implements it (#310) is merged.
Builds on [ADR-0086](0086-a-picture-says-what-made-it-and-a-cost-can-be-asked-first.md)
(the estimate and the reservation are one amount) and
[ADR-0074](0074-an-integration-describes-itself-and-is-handed-the-studios-services.md).
Supersedes nothing.

## Context

A budget is held to the price in the model's profile, and two of those prices
were wrong. FLUX dev was $0.005 a picture and Nano Banana Pro $0.003; fal's
pages, read on 2026-12-22, charge $0.025 a megapixel and $0.15 a picture. A
$1 budget let 200 and 333 pictures through, for about $5 and $50.

Behind the numbers was their shape. A profile held one number per call, while
fal charges by rule: by the megapixel, by the second at a resolution, by the
request with extras, by the token. Each tool that needed more than one number
had its own table and arithmetic, and nothing said when a price was read.

## Decision

**A price is a rule, as data, in the profile** (`PriceRule` in
`packages/fal-media/src/types.ts`):

| `per` | What it says |
|---|---|
| `request` | An amount, or one for each value of a parameter; extras, each added when the parameters it names have the values it names; optionally times the outputs asked for |
| `second` | An amount, or one for each value of a parameter, times the seconds a parameter asks for or the caller measures (the length of an audio); optionally multiplied over a length, and with an amount for each item of a list past the free ones |
| `megapixel` | An amount for each megapixel of the size a parameter names, rounded up |
| `token` | Not known before the call; optionally an amount to reserve for it |

**Every price says where it was read and on which day** (`source`). A price
nobody has read has no day and says what is not verified (`unverified`), and
so does a rule that rests on something unverified. Whoever is told the amount
is told that too: `pva_estimate_cost` gives it as the call's `note`, a new
optional field of the `CostEstimate` contract.

**One function answers**, `priceOf(profile, parameters, measured)`: an amount,
or that it is not known, and why. A parameter the request leaves out has its
default from the profile's schema. The reservation, the estimate, the tools'
messages and the client's count all go through it. A picture is priced from the
request that is sent.

**A rule is checked when the profile is defined.** An amount that is not a
finite number above zero, an unknown kind, an empty table, a size without
pixels, or a price with no day that is not marked as never read
(`readOn: null`, with `unverified` saying so) is refused, naming the profile
and the field. `priceOf` never answers zero: every fal call is paid, so a rule
it cannot use is a price that is not known.

**A price that is not known is refused under a budget**, as before, and the
refusal now says why. Without a budget the call is recorded as unpriced.

`estimatedUnitCost` stays, for a reader that shows a profile, but is no longer
written by hand: it is what the rule makes of the endpoint's default request,
or null. The three H3 endpoints' was $0.48 and is $0.65 (five seconds at 2K);
no tool reserved it. FLUX 3 Max's was $0.2125 and is $0.85.

### What is not verified

- **FLUX dev's sizes.** That fal rounds up is its own rule: "Images are billed
  by rounding up to the nearest megapixel"
  (https://fal.ai/models/fal-ai/flux/dev). The pixels behind its names for a
  size are neither on its pages nor in its OpenAPI schema. They are data
  marked unverified, and the estimate says so: if fal's are more, it charges
  more. Whether its megapixel is a million pixels is not said either; that is
  the reading that charges more. So 16:9 (1024×576) is held at $0.025 and 1:1
  (1024×1024) at two megapixels, $0.05, which may be twice what fal takes.
- **FLUX fill** was not found at fal on 2026-12-22: its page, its `llms.txt`
  and its schema all answer 404, so the endpoint looks retired. Its $0.006 is
  the number it had, with no day, and says so. Removing the profile is another
  change.

No tool asks for 4K, for Nano Banana Pro's web search, for Meshy's preset clip
or for H3's reference to video: their rules are written all the same. Whether
web search's $0.015 is by the picture or by the request is not said; it is
counted by the picture.

### Each profile against its page

`https://fal.ai/models/<endpoint>/llms.txt`, read on 2026-12-22:

| Endpoint | Page |
|---|---|
| `fal-ai/flux/dev` | agrees |
| `fal-ai/flux/fill` | page missing (404), as are its schema and `llms.txt` |
| `fal-ai/nano-banana-pro` | agrees |
| `blackforestlabs/flux-3-max/text-to-video`, `…/image-to-video` | agrees (list price; the live price decides) |
| `minimax/h3/text-to-video`, `…/image-to-video` | agrees |
| `minimax/h3/reference-to-video` | differed: the first 5 reference images are free and each other one is $0.08. Now in its rule |
| `minimax/h3-max-turbo/image-to-video` | agrees |
| `minimax/h3-max/lip-sync/image-to-video` | agrees |
| `fal-ai/wan/v2.2-a14b/image-to-video/turbo` | agrees |
| `tripo3d/h3.1/image-to-3d` | agrees |
| `hyper3d/rigging` | agrees |
| `meshy/rigging` | agrees |
| `fal-ai/hunyuan-motion` | agrees |

### What stays outside

- **Live prices.** FLUX 3 Max is reserved at the price fal gives the account
  when the clip is made. The page says $0.17 a second at 720p, and the
  account has been charged $0.0425: the live price decides. The profile holds
  the page's rule, which no reservation uses, and the estimate goes on
  answering "not known".
- **New models.** None is added. A model with no profile has no price.
- **How a request is built and sent**, and how a reservation is settled. One
  thing read on the same day is corrected beside the prices: Nano Banana Pro
  takes a seed, which its profile did not say, so the image tool refused one.

## Alternatives considered

- **Correcting the two numbers.** FLUX dev has no one number: it turns on the
  size. The next model would have brought its own arithmetic again.
- **A function in each profile.** It can say anything, so it cannot be listed,
  checked for a value it forgot, or shown to a person.
- **Asking fal for every price.** It needs a key and the network before an
  estimate can answer, and gives a unit price, not how many units a request is.

## Consequences

- A budget set before this change lets fewer pictures through: a $1 budget
  draws 40 FLUX dev pictures at 16:9 and 6 of Nano Banana Pro. What was already
  settled on a ledger is not rewritten.
- For every model whose code agreed with fal's page no amount moved; a test
  keeps the old arithmetic and compares the two over every combination its tool
  accepts.
- A new model's price is an entry and a test. A test also fails on a rule that
  names a parameter the endpoint does not have, or has no price for a value it
  takes.
- A price goes stale in silence still, but its day says how old it is.
