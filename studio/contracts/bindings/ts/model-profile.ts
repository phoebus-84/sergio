/**
 * TypeScript bindings generated from model-profile.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/model-profile.schema.json
 * Auto-generated — do not edit directly.
 */

import type { Capability } from "./vocabulary.js";

export type ModelProvider = "fal" | "comfyui" | "codex" | "local" | "elevenlabs" | "atlas";

export type MediaKind = "text" | "image" | "video" | "audio" | "model3d" | "motion" | "splat" | "posed-frames" | "word-timing";

export interface Bounds {
  min?: number;
  max?: number;
}

export interface ModelRun {
  /** endpoint: an address of the provider's API. workflow: a ComfyUI graph. checkpoint: weights in a repository. model: a model the provider knows by name. */
  kind: "endpoint" | "workflow" | "checkpoint" | "model";
  /** As the provider, or the catalogue, names it. */
  name: string;
  /** The version of the request it is spoken to with, or the repository's revision. */
  version?: string;
  /** Of a workflow, whose it is: built-in, library, or the slug of the channel or film. */
  origin?: string;
  /** Of a workflow, whose workflow of the same name it takes the place of. */
  hides?: string;
}

export interface ModelInput {
  /** The name the provider's request, the workflow or the package's call gives it. */
  name: string;
  kind: MediaKind;
  required: boolean;
  role?: InputRole;
  /** Of a text, what is sent when none is given. */
  default?: string;
  /** How many of them, for an input that is a list. */
  count?: Bounds;
  /** How long each may be. */
  seconds?: Bounds;
  /** Of a text, how long it may be. */
  characters?: Bounds;
  /** Width over height. */
  aspectRatio?: Bounds;
  /** The files it takes, by extension. */
  formats?: string[];
  /** The only places that hold it to its limits, when the model runs in others too, which hold it to none. Absent: everywhere it runs. */
  limitsAt?: Place[];
  description?: string;
}

export interface ModelOutput {
  kind: MediaKind;
  /** What this file is among several: preview, cleaned-reference. */
  role?: string;
  /** How many one call can make. */
  count?: Bounds;
  /** How long it can be. */
  seconds?: Bounds;
  /** The sizes it can be asked for, as the provider names them. */
  sizes?: string[];
  /** The shapes it can be asked for, as the provider names them. */
  aspects?: string[];
  /** The files it comes as, by extension. */
  formats?: string[];
}

export interface ModelParameters {
  "type": "object";
  properties: Record<string, Record<string, unknown>>;
  required?: string[];
  /** true: it may take more than is said here. */
  additionalProperties: boolean;
}

export interface AmountTable {
  parameter: string;
  amounts: Record<string, number>;
}

export interface RequestRule {
  per: "request";
  amount: number | AmountTable;
  extras?: ({
    when: Record<string, string | number | boolean>;
    add: number;
  })[];
  /** The parameter that says how many outputs are made, each at this price. */
  times?: string;
}

export interface SecondRule {
  per: "second";
  amount: number | AmountTable;
  seconds: {
    parameter: string;
  } | {
    measured: string;
    least: number;
  };
  longer?: {
    overSeconds: number;
    multiplier: number;
  };
  beyond?: {
    parameter: string;
    free: number;
    add: number;
  };
}

export interface MegapixelRule {
  per: "megapixel";
  amount: number;
  size: {
    parameter: string;
    pixels: Record<string, [number, number]>;
  };
  times?: string;
}

export interface TokenRule {
  per: "token";
  reserve?: number;
}

export interface RulePrice {
  basis: "rule";
  rule: RequestRule | SecondRule | MegapixelRule | TokenRule;
  currency: string;
  source: {
    /** The day the price was read there; null: nobody has read it, and `unverified` says so. */
    readOn: string | null;
    from: string;
  };
  /** What of the rule nobody has verified. */
  unverified?: string;
  /** What the call with every default costs; null when it is not known. */
  usual: number | null;
}

export interface RatePrice {
  basis: "rate";
  amount: number;
  currency: string;
  per: "thousand-characters" | "minute" | "run" | "view";
  /** published: the provider's own, written in the engine. operator: the account's, from the library's settings. */
  from: "published" | "operator";
  /** The provider does not report what a call cost: the ledger is settled at this. */
  estimate?: true;
}

export interface MachinePrice {
  basis: "machine-time";
  /** A first guess of what one run takes on a rented GPU. */
  secondsPerRun?: number;
  /** The GPU memory it wants. */
  gpuMemoryGb?: number;
  notes?: string;
}

export interface SubscriptionPrice {
  basis: "subscription";
}

export interface UnknownPrice {
  basis: "not-known";
  reason: string;
}

export type ModelPrice = RulePrice | RatePrice | MachinePrice | SubscriptionPrice | UnknownPrice;

export interface ModelFile {
  /** Its name, as what loads it reads it, or its path in the repository. */
  file: string;
  /** Where it goes under ComfyUI's models/. */
  folder?: string;
  source?: string;
  url?: string;
  sha256?: string;
  bytes?: number;
}

export interface ModelPack {
  name: string;
  repo?: string;
  ref?: string;
}

export interface ModelPlace {
  places: Place[];
  /** The weights it needs there. */
  files?: ModelFile[];
  packs?: ModelPack[];
  /** The Python packages it needs beyond ComfyUI's and the packs' own. */
  pip?: string[];
  /** About how much disk it takes, installed. */
  diskBytes?: number;
}

export interface ModelDeprecation {
  message: string;
  /** The id of the profile to use in its place. */
  replacedBy?: string;
  /** When the provider ends it. */
  sunsetDate?: string;
}

export interface ModelProfile {
  /** The provider and the name of the declaration: `fal:<profile id>`, `comfyui:<workflow>`. */
  id: string;
  provider: ModelProvider;
  runs: ModelRun;
  description?: string;
  inputs: ModelInput[];
  outputs: ModelOutput[];
  parameters: ModelParameters;
  price: ModelPrice;
  where: ModelPlace;
  /** When, and on what, it last ran well for real; absent: the declaration does not say it ever did. */
  verifiedOn?: string;
  deprecation?: ModelDeprecation;
  /** The provider answered that there is no such model. */
  notFound?: {
    on: string;
    message: string;
  };
  /** Only in the list, and computed there: the kinds of work its types satisfy. No package declares it, and it is no leave to use the model for them. */
  roles?: RoleId[];
}

export interface UnusableModel {
  id: string;
  origin: string;
  /** The file that declares it, by its path in the library. */
  file?: string;
  problems: string[];
}

export interface ModelList {
  models: ModelProfile[];
  /** Every kind of work a tool asks a model for, whatever the question was. */
  roles: ModelRole[];
  unusable: UnusableModel[];
  /** Only when a channel or a film and a role are asked for: which model would be chosen there now. */
  choice?: ModelChoice;
}

export interface ModelQuery {
  /** A channel's or a film's slug: its own ComfyUI workflows too, which go before the library's and the built-in ones. */
  channel?: string;
  provider?: ModelProvider;
  /** Only those that take this. */
  input?: MediaKind;
  /** Only those that make this. */
  output?: MediaKind;
  /** Only those that satisfy this kind of work. */
  role?: RoleId;
  /** With channel and role: the series, or the film's scene, whose choice is asked. _ for the film itself. */
  series?: string;
  /** With series: the episode, or the film's shot. _ for the scene, or the film, itself. */
  episode?: string;
}

export type Place = "cloud" | "this-machine" | "own-server" | "rented";

export type InputRole = "first-frame" | "last-frame" | "reference" | "source" | "mask" | "speech" | "voice-sample" | "transcript" | "voice-description" | "manner";

export type RoleId = string;

export interface RoleGiven {
  kind: MediaKind;
  /** What it is for. Absent: the one text, or medium, the work is about. */
  role?: InputRole;
  /** true: it is always given. false: it may be, and a model that cannot take it does the work without it. */
  required: boolean;
  /** How many are always given at once. Absent: one. */
  atLeast?: number;
}

export interface RoleMade {
  kind: MediaKind;
  /** What it is among what a model makes: speech, music, rig. */
  role?: string;
}

export interface RoleAsked {
  tool: string;
  when: string;
}

export interface ModelRole {
  id: RoleId;
  capability: Capability;
  description: string;
  gives: RoleGiven[];
  makes: RoleMade[];
  /** Only in the list: the tools that ask for it. No declaration of a role has it. */
  askedBy?: RoleAsked[];
}

export type ModelRule = "call" | "tool" | "unit" | "pipeline" | "default";

export interface ModelBinding {
  /** What was asked for. */
  role: RoleId;
  rule: ModelRule;
  /** Where it is said: the call's parameter, the file by its path in the library, the pipeline's id, the tool. */
  from?: string;
  provider: ModelProvider;
  /** The profile's id. Of a model no profile declares, its provider and the name it was asked by. Absent when it is not known. */
  model?: string;
  /** Whether model is a profile of the list. */
  declared: boolean;
  /** What is not known of it, or does not agree, and why. */
  note?: string;
  /** Where it ran; before it has, where it can. */
  where?: Place[];
}

export interface ModelRefusal {
  /** none: nobody chose one. unreadable: the file that would say cannot be read as it is. not-found: no such model. does-not-fit: it does other work. not-this-tool: the tool asked cannot use it. not-here: a key or a server is missing. */
  code: "none" | "unreadable" | "not-found" | "does-not-fit" | "not-this-tool" | "not-here";
  reason: string;
  rule?: ModelRule;
  from?: string;
  model?: string;
}

export interface ModelHere {
  model: string;
  /** null: not known, as nothing was asked to find out. */
  usable: true | false | null;
  why?: string;
}

export interface ModelChoice {
  role: RoleId;
  unit: {
    channel: string;
    series?: string;
    episode?: string;
  };
  /** null when it is refused. */
  binding: ModelBinding | null;
  refused: ModelRefusal | null;
  /** Whether the model chosen can be used here now; null when it is not known. Absent when none is chosen. */
  usable?: true | false | null;
  /** Why it cannot, or why it is not known. */
  why?: string;
  /** The others whose types fit the work. No advice to use one: that it fits does not say that it was tried. */
  wouldDo: ModelHere[];
  /** The tools that ask for this work, and what each makes of the choice. */
  tools: ChoiceTool[];
}

export interface ChoiceTool {
  tool: string;
  when: string;
  /** Whether a call of it that names no model uses the one chosen; null when that depends on what else the call says, which `said` names: it is refused otherwise. */
  uses: boolean | null;
  /** What it does with the choice, in a sentence. */
  said: string;
}
