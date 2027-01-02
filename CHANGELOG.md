# Changelog

What changed for someone who uses the studio, newest first. How a release is
cut and what its number promises: [contributing](docs/contributing.md#releases).
From 0.3.1 on, each line is the title of the pull request that made the
change, and a release is the merge of the release pull request.

## [0.14.0](https://github.com/phoebus-84/sergio/compare/v0.13.0...v0.14.0) (2027-01-02)


### ⚠ BREAKING CHANGES

* a film's 3D sets are paid once whatever stops a call, and a set's record is the engine's ([#497](https://github.com/phoebus-84/sergio/issues/497))
* who decides in a film can change while it is under way, and only a person can lower it ([#495](https://github.com/phoebus-84/sergio/issues/495))
* **gateway:** a place of a channel or of a series has 3D sets, paid once by the episode that asks ([#494](https://github.com/phoebus-84/sergio/issues/494))
* **gateway:** a series can have its own copy of its channel's character ([#493](https://github.com/phoebus-84/sergio/issues/493))
* **gateway:** a person makes and changes a character ([#492](https://github.com/phoebus-84/sergio/issues/492))
* **gateway:** a channel and a series have places of their own ([#490](https://github.com/phoebus-84/sergio/issues/490))

### Added

* a film's 3D sets are paid once whatever stops a call, and a set's record is the engine's ([#497](https://github.com/phoebus-84/sergio/issues/497)) ([f9f4ebd](https://github.com/phoebus-84/sergio/commit/f9f4ebd8ff412d9f774838292a1592bb1cc8fd1f))
* **agent:** a person publishes a release of a character ([#498](https://github.com/phoebus-84/sergio/issues/498)) ([e69bbf4](https://github.com/phoebus-84/sergio/commit/e69bbf42b0fb15a178e61c32e0ebed4ecfcb4de7))
* **agent:** a person sees and closes the jobs of a 3D set ([#500](https://github.com/phoebus-84/sergio/issues/500)) ([35a6834](https://github.com/phoebus-84/sergio/commit/35a683496328bedf1e1b2efc593844af5514dc50))
* **gateway:** a channel and a series have places of their own ([#490](https://github.com/phoebus-84/sergio/issues/490)) ([511b115](https://github.com/phoebus-84/sergio/commit/511b115ae6b1d58bacdeb9da5c7e443f67e06510))
* **gateway:** a person makes and changes a character ([#492](https://github.com/phoebus-84/sergio/issues/492)) ([f4e2f3e](https://github.com/phoebus-84/sergio/commit/f4e2f3e57971f5a8cb1977fbdab571fbdcfcbb5f))
* **gateway:** a person sets a unit's full journal aside, and work goes on in a new one ([#506](https://github.com/phoebus-84/sergio/issues/506)) ([42e7082](https://github.com/phoebus-84/sergio/commit/42e70825bf3cc4bf460ccacdc2f468b1b17a21ae))
* **gateway:** a place of a channel or of a series has 3D sets, paid once by the episode that asks ([#494](https://github.com/phoebus-84/sergio/issues/494)) ([9d33a15](https://github.com/phoebus-84/sergio/commit/9d33a153d9720bb70594d89f1d7e7c0914681baf))
* **gateway:** a series can have its own copy of its channel's character ([#493](https://github.com/phoebus-84/sergio/issues/493)) ([286b9b6](https://github.com/phoebus-84/sergio/commit/286b9b6e497f9bc46f404f21d0044b3dcc9bee67))
* **gateway:** a unit under way that asks a person is a person's to move ([#505](https://github.com/phoebus-84/sergio/issues/505)) ([bff0f30](https://github.com/phoebus-84/sergio/commit/bff0f300a4f87ecc43552e0f6813e2021c922e37))
* **gateway:** who reviews a layout sheet is a person's to lower, and can be set from the application ([#502](https://github.com/phoebus-84/sergio/issues/502)) ([fc0cd1b](https://github.com/phoebus-84/sergio/commit/fc0cd1b9c5c3816d7eff334700b9bca9f7295fab))
* who decides in a film can change while it is under way, and only a person can lower it ([#495](https://github.com/phoebus-84/sergio/issues/495)) ([8bf6365](https://github.com/phoebus-84/sergio/commit/8bf6365c62622c5a790c31f68d3b9de913cd7455))


### Fixed

* **agent:** a tool says which file it cannot read, and is not held up by it ([#507](https://github.com/phoebus-84/sergio/issues/507)) ([f9baba8](https://github.com/phoebus-84/sergio/commit/f9baba8c7f1526c14abd865f05fde0c148eb0bf7))
* **gateway:** a .uiignore that is too long is not applied ([#508](https://github.com/phoebus-84/sergio/issues/508)) ([6d0ae1a](https://github.com/phoebus-84/sergio/commit/6d0ae1ac65d5b246c698cfe87e8caaa9aac52175))
* **gateway:** a file of a level that is not a regular file is said so and stops nothing ([#503](https://github.com/phoebus-84/sergio/issues/503)) ([7916fe1](https://github.com/phoebus-84/sergio/commit/7916fe1e8739866840bc72eeeedbc47eea4b73ce))
* **gateway:** a file that cannot be read is answered with an error that says why ([#509](https://github.com/phoebus-84/sergio/issues/509)) ([db1b0e0](https://github.com/phoebus-84/sergio/commit/db1b0e0dc104780493acacf9a6361011705fba0a))
* **gateway:** an upload that ends before its file does is refused with an error ([#510](https://github.com/phoebus-84/sergio/issues/510)) ([5cf5a26](https://github.com/phoebus-84/sergio/commit/5cf5a2612d7539fa13515acb923d2f083907e77d))
* **gateway:** what a person set aside is held by the settings it is kept with, and a folder is not moved into itself ([#504](https://github.com/phoebus-84/sergio/issues/504)) ([deab1b4](https://github.com/phoebus-84/sergio/commit/deab1b45c5b9b89e99232ac73367bcbae213784e))
* **runtime:** who decides, and a budget, are told by regular files alone ([#499](https://github.com/phoebus-84/sergio/issues/499)) ([bdfb634](https://github.com/phoebus-84/sergio/commit/bdfb6346773dec4aa9d400b57e2d8adf1cd3a877))

## [0.13.0](https://github.com/phoebus-84/sergio/compare/v0.12.0...v0.13.0) (2026-12-29)


### ⚠ BREAKING CHANGES

* **gateway:** the log, a file's type and an answer's places say no more than they must ([#487](https://github.com/phoebus-84/sergio/issues/487))
* **channel:** a shared channel carries the work, and each machine keeps its own undo, locks and conversations ([#485](https://github.com/phoebus-84/sergio/issues/485))
* **gateway:** making a film, a series or an episode can be asked again safely, and makes it once ([#483](https://github.com/phoebus-84/sergio/issues/483))
* **gateway:** a person can cast a role, and move it to another version of a character and back ([#482](https://github.com/phoebus-84/sergio/issues/482))
* **cast:** a role cast for a whole film is found from its scenes and shots ([#476](https://github.com/phoebus-84/sergio/issues/476))

### Added

* **channel:** a shared channel carries the work, and each machine keeps its own undo, locks and conversations ([#485](https://github.com/phoebus-84/sergio/issues/485)) ([6b1e433](https://github.com/phoebus-84/sergio/commit/6b1e4330b1cbc8ae817e4150f502a0ccb590092e))
* **episode:** an episode's cut is laid with its sections, its voice and its music ([#486](https://github.com/phoebus-84/sergio/issues/486)) ([583513f](https://github.com/phoebus-84/sergio/commit/583513f75719623e1ed3052b380026017198994a))
* **gateway:** a person can cast a role, and move it to another version of a character and back ([#482](https://github.com/phoebus-84/sergio/issues/482)) ([6c9f1d1](https://github.com/phoebus-84/sergio/commit/6c9f1d1e13f6e96f5f830b06e2d3f83ddf9c6bc8))
* **gateway:** making a film, a series or an episode can be asked again safely, and makes it once ([#483](https://github.com/phoebus-84/sergio/issues/483)) ([4da0762](https://github.com/phoebus-84/sergio/commit/4da0762235d9d5f21d8fcd63d2c90f607f8beddb))
* **runtime:** replacing the operator key keeps what a person decided, and each decision has one judge ([#479](https://github.com/phoebus-84/sergio/issues/479)) ([b220203](https://github.com/phoebus-84/sergio/commit/b220203571ee1779cf741e34b25bb856431fd7fa))


### Fixed

* **cast:** a role cast for a whole film is found from its scenes and shots ([#476](https://github.com/phoebus-84/sergio/issues/476)) ([bbadc06](https://github.com/phoebus-84/sergio/commit/bbadc06aa67e0cd458d316824db6f31d991b5c32))
* **gateway:** the log, a file's type and an answer's places say no more than they must ([#487](https://github.com/phoebus-84/sergio/issues/487)) ([d35a438](https://github.com/phoebus-84/sergio/commit/d35a438598504f585743db472976e3c548f24159))

## [0.12.0](https://github.com/phoebus-84/sergio/compare/v0.11.0...v0.12.0) (2026-12-28)


### ⚠ BREAKING CHANGES

* **episode:** a render uses only what this engine kept of earlier ones, and the agent's editor is kept off it ([#475](https://github.com/phoebus-84/sergio/issues/475))
* **audio:** long mixes are whole, a film's true peak is measured in the file delivered, and bad inputs are refused before they cost ([#473](https://github.com/phoebus-84/sergio/issues/473))
* **engine:** a take puts back every file it made, what you changed of it is kept, and no reply to a review is lost ([#472](https://github.com/phoebus-84/sergio/issues/472))
* **cut:** an episode of a series has a cut, edited and rendered as a film's is ([#469](https://github.com/phoebus-84/sergio/issues/469))
* **gateway:** HealthReport requires `agent`, and each of its parts `askedAt` (contracts 0.48.0): a client that validates strictly is generated again. After a login, GET /api/agent/models, with the token, has /health say it.
* **runtime:** a stage's status says who accepts it, before it waits for anyone ([#464](https://github.com/phoebus-84/sergio/issues/464))
* **engine:** FFmpeg is found one way, and a paid step asks first whether it runs ([#462](https://github.com/phoebus-84/sergio/issues/462))
* **gateway:** an error says whether its request's key is still held, and a key let go never starts work ([#463](https://github.com/phoebus-84/sergio/issues/463))
* the engine is installed with Bun 1.5.0 ([#452](https://github.com/phoebus-84/sergio/issues/452))
* **gateway:** five refusals and states say why, by a code a client can act on ([#459](https://github.com/phoebus-84/sergio/issues/459))
* **infographics:** a scene's words are the spec's, and the checks and the CI say the truth ([#460](https://github.com/phoebus-84/sergio/issues/460))
* **channel:** vpr channel init runs nothing a channel's repository names, and commits only in one that holds its own ([#443](https://github.com/phoebus-84/sergio/issues/443))
* **series:** a series says how it is made, and an episode corrects it part by part ([#442](https://github.com/phoebus-84/sergio/issues/442))
* **gateway:** a comment is of whoever sent it, and what a person says stays theirs ([#426](https://github.com/phoebus-84/sergio/issues/426))
* **contracts:** a series' and a channel's own files have a history, with undo, as a film's do ([#425](https://github.com/phoebus-84/sergio/issues/425))
* **machines:** a rented machine is said gone only when its provider says so ([#421](https://github.com/phoebus-84/sergio/issues/421))
* **episode:** each section of an episode can be rendered alone, to a file of its own ([#419](https://github.com/phoebus-84/sergio/issues/419))

### Added

* **agent:** every way of adding a model is written, and a fal clip, music or 3D tool is read from its profile ([#461](https://github.com/phoebus-84/sergio/issues/461)) ([46a0996](https://github.com/phoebus-84/sergio/commit/46a09963bd1e7fd36dad4ae93393eabc53ee7354))
* **contracts:** a series' and a channel's own files have a history, with undo, as a film's do ([#425](https://github.com/phoebus-84/sergio/issues/425)) ([24c26e5](https://github.com/phoebus-84/sergio/commit/24c26e5e12a722d1721807d6715998c4a3e1650f))
* **cut:** an episode of a series has a cut, edited and rendered as a film's is ([#469](https://github.com/phoebus-84/sergio/issues/469)) ([260668b](https://github.com/phoebus-84/sergio/commit/260668b15cd703197c31606601f02e473bab3062))
* **episode:** each section of an episode can be rendered alone, to a file of its own ([#419](https://github.com/phoebus-84/sergio/issues/419)) ([a11f476](https://github.com/phoebus-84/sergio/commit/a11f4764b07659c66162295b726beb138695a510))
* **gateway:** a channel's characters, a series' cast and a film's places can be read ([#448](https://github.com/phoebus-84/sergio/issues/448)) ([048281b](https://github.com/phoebus-84/sergio/commit/048281b324294971cc26c2766ff2c21dbd1e577a))
* **gateway:** an error says whether its request's key is still held, and a key let go never starts work ([#463](https://github.com/phoebus-84/sergio/issues/463)) ([386a8ae](https://github.com/phoebus-84/sergio/commit/386a8aea9cb1d4ccca3501ba7cc9d16f80d03f42))
* **gateway:** five refusals and states say why, by a code a client can act on ([#459](https://github.com/phoebus-84/sergio/issues/459)) ([9da97a9](https://github.com/phoebus-84/sergio/commit/9da97a9b3ef6646f7b0468296f606d007891e225))
* **infographics:** a scene's words are the spec's, and the checks and the CI say the truth ([#460](https://github.com/phoebus-84/sergio/issues/460)) ([90c657e](https://github.com/phoebus-84/sergio/commit/90c657e22f4286d09dcad47a935af86c5ce2f6a4))
* **runtime:** a stage's status says who accepts it, before it waits for anyone ([#464](https://github.com/phoebus-84/sergio/issues/464)) ([724428f](https://github.com/phoebus-84/sergio/commit/724428f2f133dab47a6dd1488e499025a1b4bcb0))
* **series:** a series says how it is made, and an episode corrects it part by part ([#442](https://github.com/phoebus-84/sergio/issues/442)) ([577f536](https://github.com/phoebus-84/sergio/commit/577f5366b3e2a845276b13b791c23bed6d942dec))


### Fixed

* **agent:** a motion is not paid for where it could not be put on its rig ([#447](https://github.com/phoebus-84/sergio/issues/447)) ([27e7ed6](https://github.com/phoebus-84/sergio/commit/27e7ed619feb9c78f4436c22df8469db5aa143a2)), closes [#413](https://github.com/phoebus-84/sergio/issues/413)
* **agent:** Pi started from the studio hears a person's reviews, those of its own unit ([#445](https://github.com/phoebus-84/sergio/issues/445)) ([764b446](https://github.com/phoebus-84/sergio/commit/764b446b90257701ac2f9a7669cff1744853ec60)), closes [#423](https://github.com/phoebus-84/sergio/issues/423)
* **audio:** long mixes are whole, a film's true peak is measured in the file delivered, and bad inputs are refused before they cost ([#473](https://github.com/phoebus-84/sergio/issues/473)) ([746bab8](https://github.com/phoebus-84/sergio/commit/746bab887fed7a2b81ba6c2e20500756c2be241c))
* **channel:** vpr channel init runs nothing a channel's repository names, and commits only in one that holds its own ([#443](https://github.com/phoebus-84/sergio/issues/443)) ([f76e98f](https://github.com/phoebus-84/sergio/commit/f76e98f5b4e7775e60c04f76eaa7286befdc597a))
* **engine:** a take puts back every file it made, what you changed of it is kept, and no reply to a review is lost ([#472](https://github.com/phoebus-84/sergio/issues/472)) ([fdc326d](https://github.com/phoebus-84/sergio/commit/fdc326da9cf705c61317620215eabb915e11f6c8))
* **engine:** FFmpeg is found one way, and a paid step asks first whether it runs ([#462](https://github.com/phoebus-84/sergio/issues/462)) ([02a9249](https://github.com/phoebus-84/sergio/commit/02a92493a9a63433e9301956b163ec1caa365ba4))
* **episode:** a render uses only what this engine kept of earlier ones, and the agent's editor is kept off it ([#475](https://github.com/phoebus-84/sergio/issues/475)) ([31afb81](https://github.com/phoebus-84/sergio/commit/31afb81bf825294b1afd695d528f721ef5a4644f))
* **gateway:** a comment is of whoever sent it, and what a person says stays theirs ([#426](https://github.com/phoebus-84/sergio/issues/426)) ([85bbb9a](https://github.com/phoebus-84/sergio/commit/85bbb9a8a8e553b69d13726d4f58d41eae287cfa))
* **gateway:** a unit deleted and made again no longer has its history refused once ([#415](https://github.com/phoebus-84/sergio/issues/415)) ([ed9f2b0](https://github.com/phoebus-84/sergio/commit/ed9f2b04fd398f67d6f1a0ec7241f2cb99759ce0))
* **gateway:** Sergio says truly how its agent is, and a message from the web studio reaches it once ([#465](https://github.com/phoebus-84/sergio/issues/465)) ([8384952](https://github.com/phoebus-84/sergio/commit/83849525469f0d49202cb94a66dfdd638f304895))
* **machines:** a rented machine is said gone only when its provider says so ([#421](https://github.com/phoebus-84/sergio/issues/421)) ([44721a2](https://github.com/phoebus-84/sergio/commit/44721a2203f86b9c712e21631e92bd8262ee048f))
* **remotion-composer:** a correction that redraws one segment gives a video that plays evenly ([#418](https://github.com/phoebus-84/sergio/issues/418)) ([ba2988e](https://github.com/phoebus-84/sergio/commit/ba2988e6981f47f2b0e61cdb9b6b5545b3cdd02b))
* **render:** an engine whose folder cannot be written keeps its browser in your own cache ([#414](https://github.com/phoebus-84/sergio/issues/414)) ([99b2979](https://github.com/phoebus-84/sergio/commit/99b29791a861a1825356bb3faed13b958eedc937))


### Build

* the engine is installed with Bun 1.5.0 ([#452](https://github.com/phoebus-84/sergio/issues/452)) ([6f9c137](https://github.com/phoebus-84/sergio/commit/6f9c1379cb7cfd913bee49485896583ac5ad3de4))

## [0.11.0](https://github.com/phoebus-84/sergio/compare/v0.10.0...v0.11.0) (2026-12-26)


### ⚠ BREAKING CHANGES

* **tools:** a key goes only where the engine or your own environment says, and a .env holds only keys ([#412](https://github.com/phoebus-84/sergio/issues/412))
* **budget:** a person sets and changes budgets, and moves, renames or deletes what has a budget of its own or would change one: Sergio asks for it. A settings.yaml that cannot be read, or whose budget has no whole limitMicros, stops paid calls until it is mended. A price in worldlabs-atlas.json below the published one is not counted, and a 0 there is a price not known. A folder set aside, with a name that begins with `_` or `.`, is worked on from the command line once it has another name.
* **gateway:** what is made is said to be made, and a cut and its record are written together ([#405](https://github.com/phoebus-84/sergio/issues/405))
* **film:** a cut's draft plays from proxies, its edits can be taken back, and a clip can be turned off ([#400](https://github.com/phoebus-84/sergio/issues/400))

### Added

* **budget:** a person alone sets a budget, and what cannot be read stops what is paid ([#409](https://github.com/phoebus-84/sergio/issues/409)) ([315c072](https://github.com/phoebus-84/sergio/commit/315c0720f26b8b2e7eb149749f0e9a025d785ef8))
* **film:** a cut's draft plays from proxies, its edits can be taken back, and a clip can be turned off ([#400](https://github.com/phoebus-84/sergio/issues/400)) ([c636200](https://github.com/phoebus-84/sergio/commit/c636200968e03c3bc0bde036cbfd967e4343c1f3))
* **gateway:** what is made is said to be made, and a cut and its record are written together ([#405](https://github.com/phoebus-84/sergio/issues/405)) ([2f856e7](https://github.com/phoebus-84/sergio/commit/2f856e78ff157966851de097e901dd2dc1e2cf02))


### Fixed

* **agent:** a stop no longer cuts a tool that is still putting its files in place ([#402](https://github.com/phoebus-84/sergio/issues/402)) ([289d0c3](https://github.com/phoebus-84/sergio/commit/289d0c3cac42a1262678d776c4d637fb7194bcf3))
* **contracts:** every writer of the engine asks whose a file is, and hears of a move made by another process ([#396](https://github.com/phoebus-84/sergio/issues/396)) ([b4a8da7](https://github.com/phoebus-84/sergio/commit/b4a8da700123a0fe1096ec2203ff28f6a708133f))
* **gateway:** a person's files and the engine's records are known by where they really are, by any name or link ([#387](https://github.com/phoebus-84/sergio/issues/387)) ([20475f4](https://github.com/phoebus-84/sergio/commit/20475f4ad3162c481776f8125b1d8f5d05597ef4))
* **tools:** a key goes only where the engine or your own environment says, and a .env holds only keys ([#412](https://github.com/phoebus-84/sergio/issues/412)) ([142caf3](https://github.com/phoebus-84/sergio/commit/142caf3b9a0c7c0cd89f6e80447c4820089a6d8b))

## [0.10.0](https://github.com/phoebus-84/sergio/compare/v0.9.0...v0.10.0) (2026-12-24)


### ⚠ BREAKING CHANGES

* **runtime:** a spec sent back holds the building of its episode ([#382](https://github.com/phoebus-84/sergio/issues/382))
* **gateway:** a client that validates with the contracts takes 0.32.0 (three new kinds of journal line, `unfinished`, `choosable`, `address`, `several`, `registeredFrom`, the refusals STEP_UNFINISHED and line-changed).
* **gateway:** a request that starts paid work is made once ([#375](https://github.com/phoebus-84/sergio/issues/375))
* **tools:** a tool writes and reads only inside its unit, and a file it is given is opened alone ([#371](https://github.com/phoebus-84/sergio/issues/371))
* **generations:** an asset's generations are listed from its history, and its prompt is a file with versions ([#367](https://github.com/phoebus-84/sergio/issues/367))
* **models:** adding a model is a written page that a test follows, and a local voice is known by its files ([#368](https://github.com/phoebus-84/sergio/issues/368))
* **models:** a model is proven in a stage when a person approves what it made ([#361](https://github.com/phoebus-84/sergio/issues/361))

### Added

* **gateway:** a request that starts paid work is made once ([#375](https://github.com/phoebus-84/sergio/issues/375)) ([a127744](https://github.com/phoebus-84/sergio/commit/a127744ca6a85ae514f4a54d8fc4b9c9be23161d))
* **gateway:** a result is chosen, and a run is undone, as one step of the history ([#377](https://github.com/phoebus-84/sergio/issues/377)) ([957be4b](https://github.com/phoebus-84/sergio/commit/957be4b39524f80a64c5fb7c592606f03e2ba627))
* **gateway:** what a search of the archives found can be seen, and the archives are listed ([#384](https://github.com/phoebus-84/sergio/issues/384)) ([ce80acd](https://github.com/phoebus-84/sergio/commit/ce80acdf5576031b2a41818f6751d84dc80df4bb))
* **generations:** an asset's generations are listed from its history, and its prompt is a file with versions ([#367](https://github.com/phoebus-84/sergio/issues/367)) ([5926cc8](https://github.com/phoebus-84/sergio/commit/5926cc86be3f7c0e6bd41161c75afc57b3f49d7b))
* **models:** a model is proven in a stage when a person approves what it made ([#361](https://github.com/phoebus-84/sergio/issues/361)) ([f019900](https://github.com/phoebus-84/sergio/commit/f0199006875acd0db63db548b420ba01d6135ebd))
* **models:** adding a model is a written page that a test follows, and a local voice is known by its files ([#368](https://github.com/phoebus-84/sergio/issues/368)) ([d75309b](https://github.com/phoebus-84/sergio/commit/d75309ba713d598bce5c52bb183f7a7d2f7da069))


### Fixed

* **contracts:** what is no regular file is not read ([#380](https://github.com/phoebus-84/sergio/issues/380)) ([6c5fd71](https://github.com/phoebus-84/sergio/commit/6c5fd712bf0e44b02a761c8c9d703be8ed3e2965))
* **runtime:** a spec sent back holds the building of its episode ([#382](https://github.com/phoebus-84/sergio/issues/382)) ([313141f](https://github.com/phoebus-84/sergio/commit/313141fb9479c018954ab7feead8a3cb1c5b7c63))
* **tools:** a tool writes and reads only inside its unit, and a file it is given is opened alone ([#371](https://github.com/phoebus-84/sergio/issues/371)) ([cb444d7](https://github.com/phoebus-84/sergio/commit/cb444d7e3ea193080e10411419b45facb57fc1df))

## [0.9.0](https://github.com/phoebus-84/sergio/compare/v0.8.0...v0.9.0) (2026-12-23)


### ⚠ BREAKING CHANGES

* **gateway:** the approve and reject routes require `reviewOf` of the operator, for every stage. `vpr` is as it was. @studio/contracts 0.27.0.
* **gateway:** contracts 0.26.0. A journal has a new kind of line, `unit-created`, which an earlier reader counts as malformed; the stream's `workspace` `unit-created` is said of an episode too, with `episode`, which an earlier reader's closed schema refuses; a journal's cursor may name a unit with `@` or `#` in it.
* **contracts:** contracts 0.25.0. Closed schemas gain keys a reader at an earlier version refuses: `binding` in an `ImageProvenance`, a take's `Voice` and a `WordTiming`'s `Alignment`; `choice` in a `ModelList`; `series` and `episode` in a `ModelQuery`; a `CapabilityBinding` or a `ProviderJob` of any capability of the vocabulary. An `image.provider` in a unit's `pipeline.yaml` that cannot be a model's name is refused, where it was sent to fal as one, and a `pipeline.yaml` that does not parse refuses the work asked there, where the default was used.
* **gateway:** a person frees the space of what is kept, and what went is said wherever a history is read ([#340](https://github.com/phoebus-84/sergio/issues/340))
* **agent:** research has sources, citations and reference stills, and a reference-only picture never becomes material ([#337](https://github.com/phoebus-84/sergio/issues/337))
* **gateway:** a unit's name in an address or a tool call can no longer lead out of the library ([#334](https://github.com/phoebus-84/sergio/issues/334))
* **contracts:** a role is a kind of work a model is asked for, and whether a model fits it is computed ([#327](https://github.com/phoebus-84/sergio/issues/327))
* **contracts:** what the agent writes by itself in a turn is in the history, and a stage is whose ran it ([#323](https://github.com/phoebus-84/sergio/issues/323))
* **agent:** what a tool makes goes in the history, and what was paid for is kept or said lost ([#322](https://github.com/phoebus-84/sergio/issues/322))
* **contracts:** what replaces a file keeps what it replaced, whatever its size and whoever writes it ([#319](https://github.com/phoebus-84/sergio/issues/319))

### Added

* **agent:** a generated picture records what made it, its maker can be chosen, and a cost can be asked first ([#313](https://github.com/phoebus-84/sergio/issues/313)) ([a28dad9](https://github.com/phoebus-84/sergio/commit/a28dad9169444dec6fac676f8b4784ad2e21a534))
* **agent:** research has sources, citations and reference stills, and a reference-only picture never becomes material ([#337](https://github.com/phoebus-84/sergio/issues/337)) ([603d0a1](https://github.com/phoebus-84/sergio/commit/603d0a189206139818e2fe651df08c3a2189112a))
* **agent:** what a tool makes goes in the history, and what was paid for is kept or said lost ([#322](https://github.com/phoebus-84/sergio/issues/322)) ([9e6c3f7](https://github.com/phoebus-84/sergio/commit/9e6c3f75547cb9965c942efb253eecc20487ce38))
* **contracts:** a model is a profile, in one shape whoever runs it, and one list of them ([#324](https://github.com/phoebus-84/sergio/issues/324)) ([38484e0](https://github.com/phoebus-84/sergio/commit/38484e0132a98c35aeec9ddd750247e1f30c4570))
* **contracts:** a model is chosen by the kind of work, the choice is recorded, and what cannot be taken is refused ([#344](https://github.com/phoebus-84/sergio/issues/344)) ([4085a09](https://github.com/phoebus-84/sergio/commit/4085a0990d2306b378af0722bd37c47c331280bb))
* **contracts:** a role is a kind of work a model is asked for, and whether a model fits it is computed ([#327](https://github.com/phoebus-84/sergio/issues/327)) ([0805c0a](https://github.com/phoebus-84/sergio/commit/0805c0a1b090ab10ff2c6f0096ba45d11057eaff))
* **contracts:** what replaces a file keeps what it replaced, whatever its size and whoever writes it ([#319](https://github.com/phoebus-84/sergio/issues/319)) ([b526072](https://github.com/phoebus-84/sergio/commit/b5260723159c6e40592f6cd8f0180e3a8357660e))
* **contracts:** what the agent writes by itself in a turn is in the history, and a stage is whose ran it ([#323](https://github.com/phoebus-84/sergio/issues/323)) ([892b7a5](https://github.com/phoebus-84/sergio/commit/892b7a52d970955d5f81fcc2f1cffe6af85d2cea))
* **gateway:** a person can make a sound effect, stitch clips and render graphics from the application ([#330](https://github.com/phoebus-84/sergio/issues/330)) ([2f3e029](https://github.com/phoebus-84/sergio/commit/2f3e0291fbec7ed9cb81b966d8a482ff58eeab23))
* **gateway:** a person frees the space of what is kept, and what went is said wherever a history is read ([#340](https://github.com/phoebus-84/sergio/issues/340)) ([e020df4](https://github.com/phoebus-84/sergio/commit/e020df4e41d6acb1ec663895568311c698995ead))
* **gateway:** a person runs the agent's tools on a unit, through the gateway ([#318](https://github.com/phoebus-84/sergio/issues/318)) ([bac2cd9](https://github.com/phoebus-84/sergio/commit/bac2cd94e02990b268e3a0f96dcd1b1bd573eb09))
* **gateway:** an episode is made and changed by a route, and a series says what waits and what happened ([#347](https://github.com/phoebus-84/sergio/issues/347)) ([2fe3414](https://github.com/phoebus-84/sergio/commit/2fe34147cc402e1d4dbecc56d6a8c62a2b4aa539))
* **gateway:** an episode's spec is decided on, its sources pinned and its footage logged, from the application ([#359](https://github.com/phoebus-84/sergio/issues/359)) ([b4beb6c](https://github.com/phoebus-84/sergio/commit/b4beb6c922f9ed223217bb060b82d148c407c4be)), closes [#348](https://github.com/phoebus-84/sergio/issues/348) [#353](https://github.com/phoebus-84/sergio/issues/353)
* **media-index:** media are found by what they show, for an episode as for a film ([#320](https://github.com/phoebus-84/sergio/issues/320)) ([fc5931e](https://github.com/phoebus-84/sergio/commit/fc5931eb7c43c5eb9435047fe909f9d7c6479ab7))
* **reference-stills:** film-grab.com is searched for reference stills, by a film's credits ([#355](https://github.com/phoebus-84/sergio/issues/355)) ([df915d3](https://github.com/phoebus-84/sergio/commit/df915d34c4d849c33f3394c645ad43c82c437c0e)), closes [#339](https://github.com/phoebus-84/sergio/issues/339)


### Fixed

* a provider's file is fetched only at a public address, and a key goes only to its provider's host ([#357](https://github.com/phoebus-84/sergio/issues/357)) ([0d86501](https://github.com/phoebus-84/sergio/commit/0d865014ff435f48d59f28b5d681369969aceebe))
* **archive-media:** an archive is asked, and its files fetched, only at public hosts its provider names ([#352](https://github.com/phoebus-84/sergio/issues/352)) ([5bc4f8c](https://github.com/phoebus-84/sergio/commit/5bc4f8c945999f3483feda80e8beabce0b5b4890))
* **contracts:** an approval given before the update still holds for a stage that now says what it asks ([#350](https://github.com/phoebus-84/sergio/issues/350)) ([e132a3a](https://github.com/phoebus-84/sergio/commit/e132a3aacdef40cb0fc295e80d6eec8fbf22e9d2))
* **fal-media:** a fal model's price is a rule in its profile, and two pictures cost what fal charges ([#315](https://github.com/phoebus-84/sergio/issues/315)) ([9df255b](https://github.com/phoebus-84/sergio/commit/9df255b85841681e9b28cd784430f07948d3721b))
* **gateway:** a unit's name in an address or a tool call can no longer lead out of the library ([#334](https://github.com/phoebus-84/sergio/issues/334)) ([3b685ac](https://github.com/phoebus-84/sergio/commit/3b685ac60e0d72a77f0daeda6dac249d099df334))

## [0.8.0](https://github.com/phoebus-84/sergio/compare/v0.7.0...v0.8.0) (2026-12-20)


### ⚠ BREAKING CHANGES

* **film:** `@studio/contracts` is 0.12.0. `approach` is a new required field on the closed answers `FilmTree`, `SceneNode`, `ShotNode` and `UnitManifestAnswer`: a client validating with the 0.11 schemas refuses every tree and manifest answer until it updates.

### Added

* **film:** a film and a scene say how they are meant to be made ([#302](https://github.com/phoebus-84/sergio/issues/302)) ([e962af2](https://github.com/phoebus-84/sergio/commit/e962af2ae9005edb93594100adfb6040141268ec))
* **gateway:** a channel and a series are made through the gateway ([#306](https://github.com/phoebus-84/sergio/issues/306)) ([a30815c](https://github.com/phoebus-84/sergio/commit/a30815ce3a8273eb00e2f9eb113cf5eb8a26c14b))

## [0.7.0](https://github.com/phoebus-84/sergio/compare/v0.6.0...v0.7.0) (2026-12-19)


### ⚠ BREAKING CHANGES

* **gateway:** every refusal has one shape, and what is not in the library answers 404 ([#290](https://github.com/phoebus-84/sergio/issues/290))
* **gateway:** a person can talk to Sergio through Pi, not only through Claude ([#279](https://github.com/phoebus-84/sergio/issues/279))

### Added

* **agent:** a paid tool can be an integration, handed money, guarded paths and its declared keys (ADR-0074, step 1) ([#282](https://github.com/phoebus-84/sergio/issues/282)) ([cb1fa73](https://github.com/phoebus-84/sergio/commit/cb1fa7346fc6b4c5a83b5c0b7c67bad1e91651ee))
* **agent:** an integration lives in its own folder and a generator registers it (ADR-0074, step 1) ([#277](https://github.com/phoebus-84/sergio/issues/277)) ([2ccac48](https://github.com/phoebus-84/sergio/commit/2ccac48dae0704c40be0b9a89848965702dfd4dc))
* **gateway:** a person can talk to Sergio through Codex ([#283](https://github.com/phoebus-84/sergio/issues/283)) ([df56ba8](https://github.com/phoebus-84/sergio/commit/df56ba8dec1efbed4effa37afde2c5c9118cf6ec))
* **gateway:** a person can talk to Sergio through Pi, not only through Claude ([#279](https://github.com/phoebus-84/sergio/issues/279)) ([4f8d52d](https://github.com/phoebus-84/sergio/commit/4f8d52d00512e1acf1710b325465ea9c612457c2))
* **gateway:** one read gives any file its length, a poster and its peaks, and a measure can be stopped ([#295](https://github.com/phoebus-84/sergio/issues/295)) ([d7e7943](https://github.com/phoebus-84/sergio/commit/d7e7943651ffc08e44ce9f2267624aebdffd06f2))
* **gateway:** the operator chooses the agent's model and effort without a restart ([#286](https://github.com/phoebus-84/sergio/issues/286)) ([fc1ca63](https://github.com/phoebus-84/sergio/commit/fc1ca634051fc5af123146fa59df44996a43a245))
* **integration:** a unit tool is handed a rented machine as a service, and the rented door is split by concern ([#297](https://github.com/phoebus-84/sergio/issues/297)) ([83a0c61](https://github.com/phoebus-84/sergio/commit/83a0c6109bc65a8418a214a21cf449c06667c930))


### Fixed

* **agent:** a link inside a unit no longer carries a tool's read or write out of the library ([#288](https://github.com/phoebus-84/sergio/issues/288)) ([d2ba880](https://github.com/phoebus-84/sergio/commit/d2ba88075b3ae51135a171a3120daadf9ce1778b))
* **gateway:** a manifest write names the state it was made on, and review threads match their contract ([#292](https://github.com/phoebus-84/sergio/issues/292)) ([acfac3e](https://github.com/phoebus-84/sergio/commit/acfac3ef3716fc0c9d463bb724334348d20e6fd3))
* **gateway:** every refusal has one shape, and what is not in the library answers 404 ([#290](https://github.com/phoebus-84/sergio/issues/290)) ([42ff043](https://github.com/phoebus-84/sergio/commit/42ff04392bd2b60b1fa6dcbf8f1696436d958d6f))
* **gateway:** the file routes cannot rewrite the engine's records, and a file has one lock and one history ([#284](https://github.com/phoebus-84/sergio/issues/284)) ([1f8a51c](https://github.com/phoebus-84/sergio/commit/1f8a51cc138bbf6cef9b92f2b7ddb375737ead51))


### Documentation

* **adr:** propose that an integration describes itself and is handed the studio's services (ADR-0074) ([#275](https://github.com/phoebus-84/sergio/issues/275)) ([0ae57f4](https://github.com/phoebus-84/sergio/commit/0ae57f4c51fb0f25200dc621e74970e4011e7de6))

## [0.6.0](https://github.com/phoebus-84/sergio/compare/v0.5.0...v0.6.0) (2026-12-16)


### ⚠ BREAKING CHANGES

* stale stages block, completions deliver what they declare, and the operator chooses how far the agent is held to the tools ([#169](https://github.com/phoebus-84/sergio/issues/169))
* **gateway:** a library file is served only to a signed address, the gateway answers only under its own names, and /health sends no key to a provider ([#268](https://github.com/phoebus-84/sergio/issues/268))
* **gateway:** a film's journal can be read page by page, an edit through the gateway is written in it, and an entry says how to undo it ([#267](https://github.com/phoebus-84/sergio/issues/267))
* **contracts:** a client can hold the gateway's answers about films, files, stages and the cut to a schema ([#261](https://github.com/phoebus-84/sergio/issues/261))
* **pipeline:** a review names the take it decides about, and a stage taken for the agent is closed only by its holder ([#260](https://github.com/phoebus-84/sergio/issues/260))
* **pipeline:** a stage answers for who asks, finished work runs again only when asked, and a claim can be given back ([#258](https://github.com/phoebus-84/sergio/issues/258))
* **gateway:** every route writes a text file one way, and a text has one limit ([#257](https://github.com/phoebus-84/sergio/issues/257))

### Added

* **contracts:** a client can hold the gateway's answers about films, files, stages and the cut to a schema ([#261](https://github.com/phoebus-84/sergio/issues/261)) ([cc3cd16](https://github.com/phoebus-84/sergio/commit/cc3cd1604e77b70e1dbb1c1a4b7767d10a9eda7c))
* **gateway:** a film's journal can be read page by page, an edit through the gateway is written in it, and an entry says how to undo it ([#267](https://github.com/phoebus-84/sergio/issues/267)) ([fa195fa](https://github.com/phoebus-84/sergio/commit/fa195fa71242497b9d33469d276cb2b8479cf65c))
* measures of a delivered file in one package, a calibrated index of consistency with references, and audited film renders ([#170](https://github.com/phoebus-84/sergio/issues/170)) ([aa6c50b](https://github.com/phoebus-84/sergio/commit/aa6c50b262b008843b1256b2412ca9368a0f3c43))
* stale stages block, completions deliver what they declare, and the operator chooses how far the agent is held to the tools ([#169](https://github.com/phoebus-84/sergio/issues/169)) ([10b80b5](https://github.com/phoebus-84/sergio/commit/10b80b5e8b37b79da6cacf136e24c76c3572696e))


### Fixed

* **gateway:** a gateway that is stopped stops, even while a client listens for its events ([#263](https://github.com/phoebus-84/sergio/issues/263)) ([ab17f31](https://github.com/phoebus-84/sergio/commit/ab17f31bde59ff86e329049ef51caa0e7630b3eb))
* **gateway:** a library file is served only to a signed address, the gateway answers only under its own names, and /health sends no key to a provider ([#268](https://github.com/phoebus-84/sergio/issues/268)) ([c73a6cf](https://github.com/phoebus-84/sergio/commit/c73a6cfb8ed82963d1b59744b9b0a33135cf191d))
* **gateway:** every route writes a text file one way, and a text has one limit ([#257](https://github.com/phoebus-84/sergio/issues/257)) ([f16a086](https://github.com/phoebus-84/sergio/commit/f16a08625b1faedea1a3b568f7d0f4428a413617))
* **gateway:** the agent session page says whether the agent takes messages, and a turn says what it cost ([#259](https://github.com/phoebus-84/sergio/issues/259)) ([fa9e6ae](https://github.com/phoebus-84/sergio/commit/fa9e6ae52e63d1f90324009b294e1a498dee8f03))
* **gateway:** the event stream says which unit, file and take an event is about, and has a schema ([#256](https://github.com/phoebus-84/sergio/issues/256)) ([69fa0ae](https://github.com/phoebus-84/sergio/commit/69fa0ae4329e2e8e48990e7c7f761c4fb6467db2))
* **pipeline:** a review names the take it decides about, and a stage taken for the agent is closed only by its holder ([#260](https://github.com/phoebus-84/sergio/issues/260)) ([d737e48](https://github.com/phoebus-84/sergio/commit/d737e4864b34c76182944adb95b3eca687e324f3))
* **pipeline:** a stage answers for who asks, finished work runs again only when asked, and a claim can be given back ([#258](https://github.com/phoebus-84/sergio/issues/258)) ([9554a71](https://github.com/phoebus-84/sergio/commit/9554a712ac8c212dfb61eae49d2e6d6151df91e8))

## [0.5.0](https://github.com/phoebus-84/sergio/compare/v0.4.2...v0.5.0) (2026-12-15)


### ⚠ BREAKING CHANGES

* **composer:** the application keeps only generic kits; the 16:9 lesson format's kits are retired ([#162](https://github.com/phoebus-84/sergio/issues/162))

### Added

* **contracts:** the library's listing and a film's tree have schemas, and /events answers a page of another origin ([#197](https://github.com/phoebus-84/sergio/issues/197)) ([b9145bc](https://github.com/phoebus-84/sergio/commit/b9145bc47df6ad135f4c728a0f2f142cc8ed0b84))
* **gateway:** a client reads a unit's session with the agent, writes to it and stops it ([#188](https://github.com/phoebus-84/sergio/issues/188)) ([#204](https://github.com/phoebus-84/sergio/issues/204)) ([7856edc](https://github.com/phoebus-84/sergio/commit/7856edc445a98d3d1b52a6c012957aef79c1474b))
* **install:** install on Windows in Git Bash, measured on each system ([#163](https://github.com/phoebus-84/sergio/issues/163)) ([3a6bc98](https://github.com/phoebus-84/sergio/commit/3a6bc98cb6ad630172e13975e64d0629cf907555))
* **release:** the engine is packaged for each system, and attached to a release by hand ([#168](https://github.com/phoebus-84/sergio/issues/168)) ([8c2df89](https://github.com/phoebus-84/sergio/commit/8c2df893e830a274452a6623bddaf9718c9194f5))
* rented machines run whole batches on request, only within the cost cap the operator approved ([#180](https://github.com/phoebus-84/sergio/issues/180)) ([16c2be7](https://github.com/phoebus-84/sergio/commit/16c2be79b72320276f77efe41b3bd6d21ef59edb))


### Fixed

* characters stand after two clips in a row and turn their heads in the picture, a release keeps every clip as it was played, and a quad model can be rigged ([#174](https://github.com/phoebus-84/sergio/issues/174)) ([aa11d4d](https://github.com/phoebus-84/sergio/commit/aa11d4dbb770b74cf40a614b1354611ad84d5582))
* **gateway:** a request the caller got wrong is refused with its own status, and two writes of a file cannot both succeed ([#252](https://github.com/phoebus-84/sergio/issues/252)) ([99008a7](https://github.com/phoebus-84/sergio/commit/99008a7531e7a4952199536a69d608f0cf4326bc))


### Documentation

* the README links the studio in 95 seconds ([#175](https://github.com/phoebus-84/sergio/issues/175)) ([90cbbf1](https://github.com/phoebus-84/sergio/commit/90cbbf1ef0d6dd7fb70764cdb678c59fe530c930))


### Refactoring

* **composer:** the application keeps only generic kits; the 16:9 lesson format's kits are retired ([#162](https://github.com/phoebus-84/sergio/issues/162)) ([373f5e3](https://github.com/phoebus-84/sergio/commit/373f5e3babca27d27ba9d5ee328cae09ecbe0839))

## [0.4.2](https://github.com/phoebus-84/sergio/compare/v0.4.1...v0.4.2) (2026-12-03)

The documentation starts where a person does: with the one-line installer.

### Documentation

- **Installing starts with one line.** The install guide (the site's
  "Install and composition" page) and the README open with the installer,
  what it does and how to keep up with `sergio update`; installing by hand
  and working on Sergio follow.
- **Commands run with Bun.** Bun installs Sergio's dependencies and runs its
  scripts, so the guides now say `bun run …` where they said `npm run …`
  (`bun run --filter <package> <script>` for one package), and the installer
  checks the machine with `bun run doctor`: one tool to have, not two.

## [0.4.1](https://github.com/phoebus-84/sergio/compare/v0.4.0...v0.4.1) (2026-12-03)

One line installs Sergio, and `sergio update` keeps it at the newest release.

### Added

- **One line installs Sergio.**
  `curl -fsSL https://raw.githubusercontent.com/phoebus-84/sergio/main/install.sh | sh`
  checks the system (macOS; Linux is experimental) and the runtimes (mise, or
  Node 22+ and Bun), clones Sergio into `~/sergio` at the newest release,
  installs its runtimes and dependencies, checks the machine (`npm run doctor`,
  which reports what is missing and installs none of it) and makes a studio
  folder, `~/sergio-studio`. `--dir`, `--studio`, `--library`, `--ref` and
  `--no-studio` change that; run again, it updates. See
  [Install → Alpha](docs/install.md#alpha-install-sergio).
- **`sergio update` keeps a checkout at the newest release.** It fetches the
  releases, checks out the newest (or `--to=vX.Y.Z`), installs again and
  prints what the releases in between changed. A checkout on a branch is a
  developer's, and is left to git.

### Documentation

- **Which systems Sergio runs on.** The install guide says what is tried
  (macOS on Apple Silicon), experimental (Linux) and not supported (Windows).

## [0.4.0](https://github.com/phoebus-84/sergio/compare/v0.3.0...v0.4.0) (2026-12-03)

Sergio leaves its own repository: it installs into a studio folder of yours,
as a Claude Code plugin, a Pi package or a Codex plugin, and the repository
becomes the home of whoever develops it.

### Needs action

- **Sergio no longer works from the repository root.** The root has no
  `.mcp.json`, no production skills and no production hooks: a session there
  is the developer's. Make a studio folder with `bin/sergio init <folder>`
  (`--library=<path>` keeps your library), put your keys in its `.env`, and
  start Claude Code, Pi or Codex there. The browser studio's agent sessions
  follow on their own. A library kept inside the checkout still works, but is
  meant to move out (ADR-0058).

### Added

- **Sergio installs into a studio folder of yours.** `bin/sergio init <folder>`
  makes a library there (or links yours with `--library`) and turns Sergio on
  in that folder only: for Claude Code, the plugin `sergio@sergio` served from
  your checkout (the producer's skills, the `pva` server and its hooks); for
  Pi, the checkout's package `studio/agent`, which carries the same skills and
  the producer's brief and keeps Pi's edits off the checkout; for Codex, the
  same plugin through a portable manifest, on in that folder and off in your
  user configuration, with the `pva` server declared in the folder. The
  producer is denied edits to Sergio's code, and keys are read from the
  studio's `.env` or the environment. `bin/sergio` is the command a harness
  starts (`sergio mcp`, `sergio hook …`, `sergio statusline`,
  `sergio version`). See [Install → Alpha](docs/install.md#alpha-install-sergio).
- **Sergio reports its own failures.** When a tool errors or does the wrong
  thing, `pva_report_issue` drafts a GitHub issue (what happened, what Sergio
  was doing, the error, the engine) with paths, keys and addresses removed,
  saves it in `library/.reports/` and returns a link that opens it filled in.
  It never posts: you read it and say yes.
- **A home for whoever develops Sergio.** The repository's instructions are
  now the developer's alone: a short `AGENTS.md` (which `CLAUDE.md` imports),
  a code map generated from the manifest (`docs/map.md`), rules that load with
  the files they govern (`.claude/rules`), a read-only `explorer` agent, and
  language servers for TypeScript and Python (`mise install`).

### Fixed

- **The agents the browser studio starts reach the gateway.** Pi and Claude
  sessions started by the gateway are now given its address and token. They
  used to read a token from a `.env`, and a stale one there made every call
  to the gateway (budget, paid generation, channels) fail with 401, which the
  status line reported as "Gateway reports no library roots".

### Documentation

- **How a release is made.** Pull request titles are conventional and checked,
  each one is a line of this changelog, and a release is the merge of the
  release pull request ([contributing](docs/contributing.md#releases)).

## 0.3.0 — 2026-12-03

The product is called Sergio. Characters walk round what is in their way,
touch things and speak with a face drawn on the head; music is written as
code or generated; your other machines are declared once and the tools go
there themselves; a film's location can be made in three dimensions; and a
channel, a series or a film can take a ready-made style.

### Needs action

- **The product is called Sergio.** The name it had is gone from the code,
  the documentation and what the tools say. Nothing a library keeps is
  renamed: the tools are still `pva_*`, the variables `AVG_*`, the packages
  `@av/*` and `@studio/*`, the manifests `studio.video/v1alpha1`. What moves:
  - **The render engine's defaults.** The clone on an engine is looked for in
    `~/sergio` and its cache in `~/.cache/sergio/render`. An engine whose
    entry in `render-hosts.json` names `repo` and `cache` is not affected;
    one that relied on the defaults moves its clone there, or names where it
    is.
  - **The archive cache** is `~/.cache/sergio/archive-media`. The old folder
    can be deleted; the new one fills as media is fetched.
  - **The gateway's `/health`** answers `service: "sergio-gateway"`.
  - **The root package** is named `sergio`.

### Added

- **Characters speak, with a face drawn on the head.** A rigged character
  gets a face — eyes, brows and a mouth that makes the shape of each sound,
  feelings, a look, blinks — drawn by code on its head, moved by one face
  timeline made from an aligned take (ADR-0059). `pva_make_face` (Blender,
  local, free) finds the features painted on the head, or places them, and
  keeps the face with a sheet to read; `pva_release_model { …, face }`
  releases it with the rig (a rig already released gets a new release with
  its face). In `pva_rig_shot` and `pva_stage_shot` an act `says` a take,
  `feels` and `looks` — at the camera, a direction or another player, the
  head turning — and the tool says how the mouth followed each voice; the
  takes come back laid on `<shot>.speech.wav`, as long as the shot, to lay
  with the clip. `pva_face_timeline` makes the timeline alone, and the kit
  `interprete@1.2.0` draws it on its SVG figure. Italian by rule, English
  from CMUdict, other languages from the voice's loudness. `@av/face` is the
  reusable package. **A face holds to about 50° from the camera** on a round
  head (past it the mouth is seen at less than half its size), and a realistic close-up is not what it is for. On a `.blend` set,
  give `fps` with a line. A new 3D character that will speak is best
  generated from its picture with the face left off (the `character-forms`
  skill says how). Released rigs are not changed: to give one a face, make
  it and release again.
- **A film's location in three dimensions.** A place many shots return to
  can be made once, from pictures of it, and every angle taken from it
  (ADR-0057). `pva_location_set` poses the pictures, `pva_location_views`
  renders the place from other sides (stills, and a plate), `pva_location_splat`
  makes a Gaussian splat — a draft first, the refined one only on your word —
  and `pva_location_mesh` a GLB. `pva_stage_shot` takes that GLB as its set
  (`locationSet`, or any `.glb` of a place as `set`), with `setScale`,
  `setTurn` and `setMove`. It is World Labs Atlas, paid, on the film's
  budget: set `WLT_API_KEY` (the name Atlas's own tools read) in your
  environment or the untracked `.env`, and say your plan and your rate
  card's prices in `library/.render/worldlabs-atlas.json`. Views are 720p at
  most: references and plates, not final picture. **It has run against the
  real service once**, posing, a draft splat and a mesh of a kitchen; views,
  a refined splat and cancelling have not, so make their first run small
  ([running](docs/running.md#a-location-s-3d-set)). A set's mesh says where
  its floor is and where the floor is open; on the stage, the camera stays
  inside a place's walls.
  `@av/worldlabs-atlas` is the reusable client; the capabilities are
  `world.reconstruct`, `world.mesh` and `world.render`.
- **Your other machines, declared once.** `library/.render/machines.json`
  (`AVG_MACHINES` names another file) says which machines you have, how SSH
  reaches each (an alias of your SSH config), what each is for (`remotion`,
  `blender`, `comfyui`, `heavy-cpu`, `heavy-gpu`) and in which order to use
  them, `"local"` included. The tools route by it, so you no longer tell the
  agent "use that machine, connect with ssh …", and the skills tell it never
  to ssh there by hand (ADR-0056). Nothing changes until you write the file.
  - **ComfyUI speech** reaches a server that listens only on its machine's
    loopback through a tunnel the tool opens on a free port when it is
    needed. The tool checks the tunnel, reuses it and closes it when the
    studio exits; no `ssh -N -L` by hand. It holds the machine's GPU lock
    (`gpuLock`, taken with `flock`) around each call, and the receipt names
    the machine. `AVG_COMFYUI_URL` still goes over the file; `comfyui.json`
    keeps the nodes' settings and is the fallback for the address.
  - **Renders.** A `remotion` machine is an engine by its name; its settings
    go over `render-hosts.json`, which still works on its own; `auto` tries it
    first. Without `host`, `pva_compose_video` renders where
    `prefer.remotion` says (here when it says nothing), and `host: "local"`
    renders here.
  - **Reports.** `pva_capability_status` and `pva_config` list each machine,
    whether it answers over SSH (and ssh's reason when it does not), its
    system, cores and Blender version, and where each role goes.
  - **Blender.** `pva_stage_shot`, `pva_rig_shot`, `pva_rig_sheet` and
    `pva_blender_render` run where `prefer.blender` says: on the first
    `blender` machine that answers with a Blender the tools take, with its
    `bin` and its GPU lock, else here
    ([#121](https://github.com/phoebus-84/sergio/issues/121)). The code
    goes to the machine's engine clone by git push, the files once by content,
    and the output comes back checked byte for byte; the tool keeps it as a
    local result, with `machine` in its provenance, and says where Blender ran.
    A tool's `machine` (`"local"` or a name) picks the place. Files a `.blend`
    names go with it when they are in the channel or film, named relative to
    it. A Blender job, like a render, runs committed code only:
    `packages/blender` too.
  - `@av/machines` is the new package. render-worker's SSH transport moved
    there and render-worker re-exports it, so an engine now needs
    `packages/machines` committed too.
- **Any ComfyUI workflow, through the studio's tools** (ADR-0055). The
  operator's ComfyUI server ran only speech; it now runs any graph written
  down as a workflow — an API-format export with `{{placeholders}}`, its
  inputs, outputs and the nodes and models it needs.
  - `pva_comfyui_workflows` lists the built-in workflows, the operator's
    (`library/.render/comfyui/workflows/`) and a channel's or film's own
    (`<channel>/comfyui/workflows/`), and whether the server has each one's
    nodes and models, read from `/object_info` without running anything.
  - `pva_comfyui_run` runs one in an episode, a channel source or a film
    unit: files of the workspace uploaded under their hash, what it made
    written by kind with `<file>.comfyui.json` beside it (workflow and graph
    by hash, values, seeds, models, server version, GPU time). $0; the GPU
    time also goes to an episode's or film unit's journal. The server is the
    one speech finds, a machine of `machines.json` included: the tool opens
    the tunnel, holds the machine's GPU lock for the whole run (waiting for
    it as long as a run may take) and names the machine in the receipt.
  - The server is asked first, through `/object_info`, for every node, every
    input its version requires and every model file: what is missing is
    said before anything runs, with the files each loader has.
  - Model files are inputs with defaults: a server that names them
    otherwise sets its names once in `.render/comfyui.json`
    (`workflowDefaults`), with no copy of the workflow.
  - Built in: Z-Image Turbo (text to image), FLUX.2 [klein] 4B (image edit)
    and Wan 2.2 TI2V 5B (video), run on a real server; ACE-Step v1 (music),
    not yet.
  - `pva_synthesize_speech` with `provider: "comfyui-qwen"` takes
    `voiceDesign`: a voice made from a description, kept on the server with
    `saveVoiceAs` (under consent bound to that name) for every later line.
  - `pva_capability_status` says which workflows the server can run.
  - New package `@av/comfyui`: the ComfyUI client and templates, moved out of
    `@av/comfyui-speech`, which depends on it unchanged.

- **Generated music is a source of its own.** Music composed as Strudel code
  stays the default, no longer the only music the studio makes: a cue may
  be generated with a model (a music workflow, `pva_comfyui_run`) as it may
  be licensed or supplied, with its workflow, model, seed, tags and lyrics in
  its receipt. It goes in `music/` and on the cut's music track like any
  cue; `pva_music` lists it. ADR-0053 is amended accordingly.

- **Style templates: a ready-made look, never required.** A channel, a
  series, a film or a scene may take a style — "make it in the risograph
  style", "prepare this scene using 'Tide riso'" — and nothing has to
  (ADR-0054).
  - A template is a brief (`STYLE.md`) whose values all come from parameter
    files: a palette of named colours, and values with the control each asks
    for. Nine ship with the studio (woodblock print, risograph, flat
    minimal, oil pastel, cut paper, storybook cel, neon city, chalkboard
    explainer, bold flat explainer); a library keeps its own in `_styles/`,
    a channel or film in `styles/`.
  - `pva_styles`, `pva_apply_style`, `pva_style` (the brief a unit reads,
    every value filled in), `pva_set_style`, `pva_save_style`; the creation
    tools take `style`, and a new film takes its style's format.
  - Changing a style makes what read it stale, in chain: each unit keeps a
    pin on the style it read (`source/pins/style.json`), and a changed
    colour makes a film's bible, its scenes' direction, its shots' plans and
    takes and the renders above them stale until redone.
  - In the web studio: a style picker when a film is made, and a Style panel
    on a channel's, series', film's and scene's overview — colour pickers,
    a control for every value, the brief as it will read, and what saving
    makes stale.

- **Music written as code.** A piece is a file of [Strudel](https://strudel.cc)
  code, `music/<name>.strudel`, in an episode, a channel source or a film
  unit; the studio renders it locally at $0 (ADR-0053).
  - `pva_music_check` evaluates a piece without a sound: its parts, the
    events and notes of each, and what is wrong with it — a sound that does
    not exist, a control the engine ignores, two reverbs asked of one orbit.
  - `pva_music_render` writes a WAV: a stretch of cycles or the whole piece,
    some parts or all, with a tail or as a seamless loop, with stems; brought
    to −18 LUFS with one gain, never compressed. `<file>.music.json` beside
    it holds the measurements the agent mixes by — loudness, the peak and
    when it falls, spectrum by band, stereo image, the level through time,
    and the same for each stem — and what to listen for: a loop whose parts
    do not come round, an ending cut while it sounds.
  - `pva_music` lists a workspace's pieces and their renders.
  - In the web studio a `.strudel` file opens with a player on the same
    engine (`Ctrl+Enter` plays, `Ctrl+.` stops), its events drawn part by
    part, and a form to render it; episodes and film units have a **Music**
    tab.
  - Three skills hold what was tested against the engine: `strudel-music`,
    `strudel-sounds` and `strudel-forms`. `film-sound` now makes a score
    here when none is supplied or licensed.
  - `@av/strudel` is the reusable part: a piece checked and rendered offline
    in a headless Chrome, with `strudel-render` for the shell. It is
    AGPL-3.0-or-later, as Strudel is; the other packages stay Apache-2.0.
  - Rendering needs a Chrome: `npm run doctor` shows which is used, and
    `STRUDEL_CHROME_PATH` names another.
- **A skeleton for a 3D model** (`rig.create`): `pva_rig_model` sends a model
  to a rigging service through fal — Hyper3D for a human, a quadruped, a
  bird, a dragon, a kaiju or a body described in words; Meshy for humanoids
  on a standard skeleton, with a walk and a run — on the episode's budget, at
  $0.20 a rig. Hyper3D is asked for `core` skinning, which tore the surface
  a tenth as often as the service's own default on the figures tried. What
  comes back is examined before the tool answers: vertices no bone moves,
  bones outside the body, a body that stands on nothing, a left with no
  right, clips that move nothing. A rig that fails is kept and not released.
  A model that faces another way is turned to face +z before it is sent. The
  exam also says where the body stands and whether vertices follow more than
  four bones, which some renderers do not read.
- **A rig posed and looked at**: `pva_rig_sheet` puts a rigged model in
  known poses in Blender, at no cost, and renders them on one sheet beside
  the rig — for a two-legged body arms up, arms down, reach, step, wide, head
  turn and bow, each from the front, three-quarter and the side; for any
  other, each of its largest limbs swung, or poses of your own. The clips
  that came with the rig are played over six moments each. For every pose
  it says how much of the surface was strained and how many edges were torn,
  and marks the poses that went further than a sound rig does. For a
  two-legged body it also finds a hand that goes into the head, the body or
  the other hand, or a leg into the other, in each pose and through each
  clip, with how deep and when: a wave made from a sentence put the
  lamplighter's hand 9% of his height into his head. It is the
  step between `pva_rig_model` and a release: the first rigs made all passed
  the exam at rest, and it was the poses that told them apart.
  `@av/blender/rig-sheet` is the reusable part.
- **Motion for a rig**, three ways. Each gives a clip beside the rig,
  `<rig>.clip.<name>.glb`, that `pva_rig_sheet` plays.
  - **Stock clips, asked for with the rig.** `pva_stock_clips` lists what
    Hyper3D has, free: 113 for a human body, and clips for eight kinds of
    animal. Name up to ten by id in `clips` on `pva_rig_model`: they come
    with the rig, filed under their names, at no price beyond the rig's.
  - **A clip carried from another skeleton**: `pva_retarget_clip`, local and
    free. Bones are paired by the part they play and every turn is copied in
    the world from the rest pose, so the two skeletons may name, point and
    size their bones differently and rest in different poses. Two-legged
    bodies by name; any other with a `map`.
  - **A motion from a sentence** (`motion.generate`): `pva_generate_motion`
    asks Hunyuan Motion through fal for a person's motion, $0.08 on the
    episode's budget, keeps it in `assets/motion/` and carries it to the
    rig.
  - `@av/blender/clip-sample` is the reusable part: a clip in a `.glb` or an
    `.fbx` read as turns from the rest pose, in the world.
- **A rigged character, filmed**: `pva_rig_shot` films a rig playing one of
  its clips, locally and at no cost, into `assets/video/<shotId>.mp4` — a
  clip of video like any other, with no sound. The camera is asked for in a
  shot's words: front, three-quarter, side or back; full, medium or close.
  It follows the body as it travels, in the film's own size and frame rate,
  on a colour of your choosing, with or without a floor that takes the
  shadow. It is one character on an empty stage; a set is still a Blender
  scene. With it, a picture becomes a model, a rig, a motion and footage
  without a script written by hand. `@av/blender/rig-shot` is the reusable
  part.
- **A model or a rig released as a character's form in one step**:
  `pva_release_model` takes it from the episode that made it and makes it
  the character's, locally and at no cost.
  - **The figure is stood once, in its file**: facing +z, its feet on y 0,
    its middle over the origin, as tall as `height` says in metres. One node
    above the scene's roots carries the turn, the size and the move, so the
    body, its textures and its clips are the bytes the services returned,
    and no scene turns or lifts it again.
  - It lands in `characters/<id>/forms/<form>/<release>/` with its clips,
    its pose sheets, the picture it was made from, the provenance of the
    model, the rig and each clip, and a `form.json` that names every file's
    source by hash. The form (`rig-3d`, or `model-3d` with no skeleton) is
    given its actions from the clips, and the release is recorded with what
    made it.
  - A rig is refused when its exam fails, and when it was not posed since
    its file last changed. A clip is released as an action only when it was
    played on the rig's sheet; the others are left out and named.
- **Characters in one picture, and in a place**: `pva_stage_shot` films
  several rigged characters on a set or on an empty stage, locally and at
  no cost, into `assets/video/<shotId>.mp4`.
  - Each player is a role of the cast or a rig of the episode. It starts at
    a place, turned as its mark is or towards another player, and does one
    thing after another: a clip, a walk to another place while a clip
    plays, a turn, a wait.
  - **A walk goes at its clip's pace**, read from the foot that carries the
    body: the body is moved as far as its feet step. Given a time of its
    own, a way is taken in that time, and the tool says the feet slide.
  - **A walk goes round what stands in its way**: a thing of the set, a
    player who goes nowhere in the shot. It steps onto a kerb or a stair,
    and keeps off the edge of one when there is room beside. With no way
    round, or with someone standing where it is sent, the shot is refused
    and what stands there is named, instead of the walk going through it.
  - **Characters touch things.** `reach` in an act brings a hand or a foot
    to a mark of the set, to a thing of the set or to a part of another
    player — a hand, a shoulder, the head — and keeps it there over what
    the clip does; two hands that reach for each other meet between the
    two. `take` puts a thing of the set in a hand, where it stays through
    a walk and whatever follows; `put` puts it down on a mark or on the
    floor; one player takes it from another's hand. An arm is as long as
    it is: the tool says how far the hand stayed from what it reached
    for, and a hand that does not get to a thing does not take it.
  - **A set is a `.blend` of the episode**, in metres, with no character in
    it. An object named `mark.<name>` is a place by that name. The set
    brings its light and its world; its own camera films when asked, or a
    camera is asked for in words about the players it is on.
  - **Between clips a character stands**, arms beside it, instead of going
    back to its rig's A- or T-pose; lower arms would put a hand in its
    body, and the arms stop short of that. One clip gives way to the next,
    or to standing, the short way round: a limb no longer spins on the way.
  - It reports what one frame does not show: the share of the shot each
    player was in the picture, the share the set hid it, pairs that came to
    stand in one place, a part of a body that went into another of it or
    through a thing of the set, how many centimetres and when, and what
    was carried and where it was left.
  - Hands do not close on what they hold, and a body does not lean or step
    to reach: those are still a scene built by hand.
  `@av/blender/stage-shot` is the reusable part.
- **`pva_rig_shot` films a role of the cast.** `role` in place of `rigPath`
  films the release the role pins, after reading its files back against
  their record; the shot's provenance says who played it.
- **A fal call that runs out of time names the request it left.** The job
  may still finish and be charged; the message says which one it was.
- **The studio says what a render did.** When the render of a cut finishes,
  the cut editor says how much of the picture it drew and how much it kept
  from before: "picture: 1 of 3 windows rendered, 2 kept as they were", so a
  small change is seen to redo only the part of the picture it touched. The
  gateway's `render.completed` event carries the render's count (`work`).
- **Shorter render segments, when you ask.** An episode's render is cached in
  one-second segments, each drawn by one browser, so a short video keeps most
  browsers of a many-core machine idle. `AVG_RENDER_SEGMENT_SECONDS` (say
  `0.5`), or `AVG_RENDER_SEGMENT_FRAMES`, set on the machine that controls the
  render, makes them shorter: more browsers draw at once, for a keyframe at
  each segment and slightly bigger files. Every engine of a shared render cuts
  alike. Unset, nothing changes; another length draws its segments once more.
  How much faster it is on a big machine has not been measured yet.

### Fixed

- **A new render engine installs again.** The FFmpeg build the engines pin
  had been deleted upstream, so `setup.sh` failed on every new engine. The
  pin is now a month-end build, which the FFmpeg builds project keeps, and
  CI installs the same one.
- **`vpr doctor` no longer calls a library restored from git broken.** It
  demanded every folder `init` makes in an episode (`prompts/`, `attempts/`,
  `assets/graphics/`, …) and a series' `episodes/` folder, but git keeps no
  empty folder, so every produced episode of a channel repository counted as
  errors (143 on the operator's library) and the gateway's health said so. An
  episode now needs its `episode.yaml` and contract, a series its own files;
  the tools create the working folders when they write. Files beside the
  channels (`README.md`, `index.json`) are no longer taken for channels.

### Documentation

- **The README opens with what the studio is for, and what it is not.** The
  architecture follows it. The running guide, the workspace layout and the
  domain language now cover characters and casts, the revision an edit must
  name, and the one render of a film at a time.

## 0.2.0 — 2026-11-17

The first release with a licence, and the first with a number that means
something. `0.1.0` was never tagged: it is whatever `main` was before this.

### Needs action

- **`pva_edit_cut` wants the revision you read.** Pass `expectedRevision`
  (printed as `cut revision N` by `pva_check_cut` and by every edit; 0 for a
  unit with no cut yet), or `latest: true` for an edit that is right on any
  revision. An edit that names neither is refused.
- **A second render of a film is refused, not run beside the first.** From
  any process: the agent's `pva_render_cut`, a stage, the browser. The refusal
  says what is being rendered.

### Added

- **A licence.** `packages/` is Apache-2.0, the studio and everything else is
  AGPL-3.0-only. `LICENSING.md` says what neither covers.
- **Films** (#99): a self-contained work produced at three levels — film,
  scene, shot — each with its own cut, edited by the agent or by a person on a
  timeline and rendered with FFmpeg in the pieces that changed.
- **Speech beyond Apple Silicon** (#95): Qwen3-TTS on CPU, CUDA and ROCm
  beside MLX.
- **Speech through a ComfyUI server** (#98), with voice cloning and
  clean-then-clone.
- **A photo that speaks, and ElevenLabs speech** (#96):
  `pva_generate_avatar_speech` makes a talking clip from a photograph and an
  audio file, only with a consent record the operator wrote for that
  photograph; `pva_synthesize_speech` takes `provider: "elevenlabs"`, and its
  word timings are reused by `pva_align_take` with no second paid call.
- **Characters** (ADR-0052): a character is a record apart from how it
  appears, owned by a channel, a series or a film. It takes any form — a rig,
  sprites, a drawing made by code, a photograph, a dot, a sound, a voice alone
  — released in folders recorded with their hashes, and a series or a film
  casts it in a role, pinned to the release it wears. `pva_characters`,
  `pva_create_character`, `pva_update_character`, `pva_cast`, and the skills
  `character-development` and `character-forms`.
- **A 3D model from one picture** (`model.generate`): `pva_generate_model`
  asks Tripo H3.1 through fal for a textured model, on the episode's budget
  at the price of what is asked, and says what came back — triangles,
  materials, textures, its size and where its origin is, that it has no
  skeleton, and when it is too heavy to rig. Run against the real service on
  2026-11-17: a textured GLB, a quad FBX of 20,000 faces and a bare mesh,
  each recorded on the ledger at its price.
- **Retake** (`bench/retake`): the specification of a benchmark for what
  happens after the first take. No harness and no numbers yet.

### Fixed

- **A close shot no longer cuts the chin of a big-headed character.** In
  `pva_rig_shot` and `pva_stage_shot` every framing holds the whole head,
  from its bone's root to its top with a quarter of its height around it:
  `close` was made for a grown body, whose head is an eighth of it, and put
  the mouth of a figure whose head is a third on the edge of the picture. A
  grown body's framing is unchanged. The report says where each head is in
  the first frame (`head`).
- **Two processes writing one cut.** The gateway and the agent could both read
  a revision, both pass the check and both write the next one; the second
  replaced the first unseen. The read, the check and the write are now held
  together by a lock.
- **An edit by the agent now shows in an open editor**, and a stage that moved
  reaches the event stream (#91): the gateway reads both from the files that
  changed, whoever wrote them.
- **A render's sources are told apart by more than size and date.** A file
  replaced by other bytes of the same length, with its date put back, no
  longer counts as unchanged. Renders made before stay current.
- **A render that finishes after its cut was edited and rendered again** no
  longer takes the newer render's place.
- **A render's line in the journal is no longer dropped in silence** when the
  journal cannot be written: it is kept beside the render, written at the next
  one, and reported.
- **What a clip's lock holds when a scene is assembled** is now what the
  skills say: what the clip shows, not its place in time; assembly's notes say
  when a locked clip moved.
