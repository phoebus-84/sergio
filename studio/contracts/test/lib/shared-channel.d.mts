// Types of the shared channel made by hand, for the tests of the other workspaces.
import type { PeopleList } from "@studio/contracts/src/people.mjs"; // by its package, so that no build takes the bindings for sources of its own

export declare function newKey(dir?: string): string;
export declare function signed<T extends { kind: string }>(doc: T, key: string): T & { signature: string };
export declare function listBy(owner: string, people: { key: string; name: string; standing?: "trusted" | "left" | "revoked" }[], more?: Partial<PeopleList>): PeopleList;
export declare function putList(root: string, folder: string, list: object | string): void;
export declare function accept(root: string, key: string | null, lists: [folder: string | string[], list: PeopleList][], options?: { library?: boolean }): object;
export declare function putVouched(root: string, folder: string, key: string, list: PeopleList | null, records: object[]): void;
export declare function putLeft(root: string, folder: string, owner: string, key: string, list: PeopleList, records: object[]): void;
export declare function decidedBy<T extends object>(record: T, key: string, list: PeopleList): T & { signature: string; by: string; sig: string };
