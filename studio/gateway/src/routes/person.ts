// ---------------------------------------------------------------------------
// Who this copy's person is (ADR-0127)
// ---------------------------------------------------------------------------
//   GET /api/person   their key, what they are called, and whether decisions
//                     made with another operator key do not count any more
//   PUT /api/person   { name }: the operator's alone
//
// The key is made of the operator's and is nobody's to choose; no route signs
// anything a caller gives. What is kept is beside the operator key, in no library.
// ---------------------------------------------------------------------------

import type { FastifyInstance } from "fastify";
import { validatePeople, type PersonChange, type PersonHere } from "@studio/contracts/src/people.mjs";
import { namePerson, personHere } from "@studio/runtime";
import { refuse } from "../errors/index.js";

export function registerPersonRoutes(app: FastifyInstance, { keyFile, operatorKey }: { keyFile: string; operatorKey: string }): void {
  app.get("/api/person", {
    schema: { description: "The person of this copy, by their operator key: their public key, what they call themselves, and whether decisions of the library were made with another key and do not count now (PersonHere in people.schema.json).", tags: ["person"] } as never,
  }, async (): Promise<PersonHere> => personHere(keyFile, operatorKey));

  app.put<{ Body: unknown }>("/api/person", {
    schema: { description: "Say what this copy's person is called, or null for nothing, operator only (PersonChange; answers PersonHere, people.schema.json).", tags: ["person"] } as never,
  }, async (request, reply) => {
    if (request.principal !== "operator") {
      return refuse(reply, 403, "OPERATOR_REQUIRED", "Only the operator says what they are called: send the operator key, not the gateway's token. Nothing was changed.");
    }
    const found = validatePeople("PersonChange", request.body ?? null);
    if (found.length > 0) return refuse(reply, 400, "BAD_REQUEST", "A person is { name }: 1 to 80 characters that can be shown, or null for none.", { problems: found.map(({ path, message }) => ({ path, message })) });
    return namePerson(keyFile, operatorKey, (request.body as PersonChange).name);
  });
}
