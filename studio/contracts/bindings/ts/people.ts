/**
 * TypeScript bindings generated from people.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/people.schema.json
 * Auto-generated — do not edit directly.
 */

export interface Person {
  /** Who they are. */
  key: PersonKey;
  /** What they are called: the owner's word, in the list alone, so that it can change. */
  name: string;
  /** `trusted`: what they decide counts. `left`: only the decisions the owner kept when they left (`LeftDecisions`). `revoked`: none, their key being lost or taken. */
  standing: "trusted" | "left" | "revoked";
  /** When they were added. */
  since: string;
  /** When they left, or were revoked. A label: a date proves nothing. */
  until?: string;
}

export type PersonKey = string;

export type Signature = string;

export type ListId = string;

export interface PeopleList {
  apiVersion: "studio.video/v1alpha1";
  kind: "PeopleList";
  id: ListId;
  /** One more each time the owner changes it. */
  revision: number;
  /** The lowest version of these contracts that may read it. */
  readableFrom: string;
  /** Who signs it: one of `people`, and trusted. */
  owner: PersonKey;
  people: Person[];
  signature: Signature;
}

export interface Vouched {
  /** The unit it was signed for, `channel/series/episode`. */
  unit: string;
  /** Where it was read: a journal event's id, or a record's place in the channel, with its line where the event has no id. */
  where: string;
  /** Of the record as canonical JSON, its signature included. */
  sha256: string;
}

export interface VouchedDecisions {
  apiVersion: "studio.video/v1alpha1";
  kind: "VouchedDecisions";
  /** The list it was signed for; null when it is for the person's own copy alone. */
  list: ListId | null;
  by: PersonKey;
  at: string;
  decisions: Vouched[];
  signature: Signature;
}

export interface LeftDecisions {
  apiVersion: "studio.video/v1alpha1";
  kind: "LeftDecisions";
  list: ListId;
  /** The list's owner. */
  by: PersonKey;
  /** Who left. */
  of: PersonKey;
  at: string;
  decisions: Vouched[];
  signature: Signature;
}

export interface AcceptedLists {
  apiVersion: "studio.video/v1alpha1";
  kind: "AcceptedLists";
  accepted: {
    /** The folders of the library the list was seen in, by their names: one that has none any more is still a shared channel. */
    folders: string[];
    list: PeopleList;
  }[];
}

export interface Decider {
  /** `yours`: this copy's person. `trusted`: somebody the list trusts. `vouched`: its maker says, signed, that it is theirs. `left`: somebody who left. `revoked`: somebody whose key no longer counts. `unknown`: signed by nobody of the list. `unproven`: nothing shows whose it is. */
  standing: "yours" | "trusted" | "vouched" | "left" | "revoked" | "unknown" | "unproven";
  /** Whether it may let something go on. What holds back or costs counts either way, until a person clears it. */
  permits: boolean;
  by?: PersonKey;
  /** What the list calls them. */
  name?: string;
}

export interface KeyReplaced {
  /** When it was noticed. */
  at: string;
  /** How many decisions of the library do not verify now. */
  decisions: number;
  /** Whether there may be more: not all of a large library is read for it. */
  more: boolean;
}

export interface PersonHere {
  /** Who they are; null when a person's key cannot be made here, and `why` says so. */
  key: PersonKey | null;
  /** What they call themselves; null when they have not said. */
  name: string | null;
  /** Why there is no key: a sentence to show. The studio works without one as it did. */
  why?: string;
  replaced: KeyReplaced | null;
}

export interface PersonChange {
  /** What they call themselves; null when they have not said. */
  name: string | null;
}

export interface PersonRecord {
  apiVersion: "studio.video/v1alpha1";
  kind: "PersonRecord";
  key: PersonKey | null;
  /** What they call themselves; null when they have not said. */
  name: string | null;
  replaced: KeyReplaced | null;
}

export interface SeenList {
  apiVersion: "studio.video/v1alpha1";
  kind: "SeenList";
  /** The library's folder, whole. */
  library: string;
  /** The channel's, or the film's, by its name in it. */
  folder: string;
  list: ListId;
}
