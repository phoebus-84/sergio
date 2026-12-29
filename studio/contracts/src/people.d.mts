// Type declarations for whose decisions count (ADR-0127).
// The documents' types are generated from the schema into bindings/ts/people.ts.
import type { Decider, KeyReplaced, PeopleList, PersonChange, PersonHere, PersonRecord } from "../bindings/ts/people.ts";

/** Whose a decision is, as a client is told it. */
export type { Decider, KeyReplaced, PeopleList, PersonChange, PersonHere, PersonRecord };
/** Each route's answer, by the definition that describes it. */
export declare const PERSON_ROUTES: Readonly<Record<"GET /api/person" | "PUT /api/person", "PersonHere">>;
export declare const PEOPLE_DIR: ".people";
export declare const SIGNED_AS: Readonly<{ PeopleList: "people-list"; VouchedDecisions: "vouched-decisions"; LeftDecisions: "left-decisions" }>;
export type PeopleDefinition = "PeopleList" | "VouchedDecisions" | "LeftDecisions" | "AcceptedLists" | "SeenList" | "PersonHere" | "PersonChange" | "PersonRecord";
export declare const PEOPLE_DEFINITIONS: readonly PeopleDefinition[];
/** Problems of a document; none when it is the `definition` named, its signature aside. */
export declare function validatePeople(definition: PeopleDefinition, doc: unknown): { code: string; path: string; message: string }[];

/** Whose a decision is, and whether it may let something go on. */
export interface Standing {
  standing: "yours" | "trusted" | "vouched" | "left" | "revoked" | "unknown" | "unproven" | "unchecked";
  /** Null when this reader cannot tell: it holds no key, and the channel is not shared. */
  permits: boolean | null;
  /** The person's key. */
  by?: string;
  /** What the channel's list calls them. */
  name?: string;
}
/** What judges a person's decision: every reader of one is given it. */
export interface Judge {
  /** Whether several people decide in the channel, or did. */
  shared: boolean;
  /** Whether what a record holds back counts though nothing shows this reader whose it is: it holds no key, and cannot tell this copy's person's receipt from another. */
  mayHold?(record: unknown): boolean;
  standingOf(record: unknown): Standing;
}
export interface People extends Judge {
  /** The list believed; null when there is none, or none that is. */
  list: PeopleList | null;
  /** Something of the list to show a person. */
  said: string | null;
}
/** Who decides in a channel or a film of the library, by its folder's name. `key`: the operator's, for a reader that holds it. */
export declare function peopleOf(root: string, folder: string, options?: { key?: string | null; warn?: (sentence: string) => void }): People;

/** The folder where the lists this copy's person accepted are kept, beside the operator key; null for a key read from no file. */
export declare function acceptedBeside(key: string): string | null;
/** What the public signature of a decision covers. */
export declare function decisionBody(record: object, signed: { list: string; by: string }): Record<string, unknown>;
/** A decision as it is vouched for: by all of its record. */
export declare function decisionHash(record: object): string;
/** A document without its signature: what is signed of it. */
export declare function unsigned<T extends { signature?: unknown }>(doc: T): Omit<T, "signature">;

/** What is kept of this copy's person beside the operator key's file; null when there is nothing that can be used. */
export declare function personBeside(keyFile: string): PersonRecord | null;
/** Keep it there. */
export declare function keepPerson(keyFile: string, person: Pick<PersonRecord, "key" | "name" | "replaced">): void;
/** The most decisions one person vouches for in a channel. */
export declare const MOST_VOUCHED: number;
interface ToVouch { unit: string; where: string; record: object }
/** Why a decision cannot be vouched for, or null. */
export declare function whyNotVouched(decision: ToVouch): string | null;
/** What it takes to say, signed by whoever holds `key`, that these decisions are theirs: how many were not said yet, and `write`. Throws when it would not be taken by its reader. */
export declare function vouching(root: string, folder: string, key: string, decisions: readonly ToVouch[], at?: string): { added: number; write(): void };
/** Keep that this copy's person accepted `list`, seen in the folder of a channel or a film of this library. */
export declare function keepAccepted(root: string, key: string, folder: string, list: PeopleList): void;
