/**
 * TypeScript bindings generated from series-template.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/series-template.schema.json
 * Auto-generated — do not edit directly.
 */

import type { Slug, RevisionNumber, ContentHash, PortableRelativePath } from "./identity.js";
import type { ThemePin } from "./channel-theme.js";
import type { GateReview } from "./gate-review.js";

export type TemplateVersion = string;

export interface SeriesComponentRef {
  id: Slug;
  version: TemplateVersion;
  bundle?: CodeBundle;
}

export interface KitPin {
  name: Slug;
  version: TemplateVersion;
  /** library/<channel>/kits/ or library/<channel>/series/<series>/kits/. */
  level: "channel" | "series";
  /** sha256 of the kit release's kit.json. */
  hash: ContentHash;
}

export interface CodeBundle {
  path: string;
  hash: ContentHash;
}

export interface TemplatePin {
  id: Slug;
  version: TemplateVersion;
  hash: ContentHash;
}

export interface SeriesEpisodeRef {
  channel: Slug;
  series: Slug;
  episode: Slug;
}

export interface SeriesFileRef {
  path: PortableRelativePath;
  hash: ContentHash;
}

export interface SheetInstantRule {
  /** Where in each matching section: its first frame, its middle, its last frame. */
  at: "start" | "middle" | "end";
  /** Shift from the anchor, in seconds; may be negative. */
  offsetSeconds?: number;
  /** Section ids this rule applies to: an exact id (a timeline LocalId), or a prefix ending in * (block-*). Absent: every section. */
  sections?: string[];
}

export interface SheetRules {
  instants: SheetInstantRule[];
}

export interface SeriesTemplate {
  apiVersion: "studio.video/v1alpha1";
  kind: "SeriesTemplate";
  id: Slug;
  version: TemplateVersion;
  compiler: SeriesComponentRef;
  validator?: SeriesComponentRef;
  /** The channel theme release this series draws with (ADR-0040); absent: the kits' own look. */
  theme?: ThemePin;
  /** The library kits this series' timelines may draw with besides the application's (avg-d1x): the channel's or the series' own, each pinned by the hash of its kit.json. */
  kits?: KitPin[];
  files: {
    schema: SeriesFileRef;
    template: SeriesFileRef;
    standard: SeriesFileRef;
  };
  sheet?: SheetRules;
  /** Whether this series' episodes are narrated: takes (the default) needs artifacts/narration/takes.json; none compiles a wordless episode with no takes. */
  narration?: "takes" | "none";
  metadata?: Record<string, unknown>;
}

export interface EpisodeSpec {
  apiVersion: "studio.video/v1alpha1";
  kind: "EpisodeSpec";
  episodeRef: SeriesEpisodeRef;
  revision: RevisionNumber;
  template: TemplatePin;
  /** Editable series-specific data, checked against the pinned series schema. Drafts may contain __FILL__; compilation must reject them. */
  data: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}

export interface SeriesReference {
  apiVersion: "studio.video/v1alpha1";
  kind: "SeriesReference";
  id: Slug;
  episodeRef: SeriesEpisodeRef;
  template: TemplatePin;
  spec: SeriesFileRef;
  timeline: SeriesFileRef;
  render: SeriesFileRef;
  report: SeriesFileRef;
  /** Preserved human approval receipt bound to these exact artifacts. Shape is not proof: the runtime must verify its signature and the files before trusting a reference. */
  approval: GateReview;
  metadata?: Record<string, unknown>;
}
