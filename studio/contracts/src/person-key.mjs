// ---------------------------------------------------------------------------
// A person's key: who made a thing, told without their secret
// ---------------------------------------------------------------------------
// A receipt (receipt.mjs) is an HMAC with the operator key: only who holds the
// key can check it, and it does not say whose it is. Here the same operator key
// gives a pair of keys. The public one is the person's id, which any copy of a
// channel may hold; what the person signs with the other is checked with it.
//
// The pair is derived, always the same for one operator key, so there is no
// second secret to keep. Another operator key is another person.
//
// This says which key signed a thing, and that the thing is as it was signed.
// Not whose the key is, nor whether it is trusted, nor when it was signed: the
// caller's to know. Nothing in the engine signs with it yet.
//
// Ed25519 as Node and bun both have it, with the same bytes from each
// (test/person-key.test.mjs holds both to fixed ones).
// ---------------------------------------------------------------------------

import { createPrivateKey, createPublicKey, hkdfSync, sign, verify } from "node:crypto";
import { canonicalJson } from "./receipt.mjs";

/** What the pair is derived for, and how: changed, it would give every person another key. */
const DERIVED_FOR = "sergio/person-key/v1";
/** An Ed25519 private key's DER up to its 32 bytes (RFC 8410). */
const PRIVATE_KEY_DER = Buffer.from("302e020100300506032b657004220420", "hex");

/** The kind of a thing signed: a signature of one kind is none of another. */
const KIND = /^[a-z][a-z0-9-]*$/;

/** The prime of the curve's field, and one of the two y of its points of order eight (the other is its negative). */
const P = 2n ** 255n - 19n;
const ORDER_EIGHT = 0x05fc536d880238b13933c6d305acdfd5f098eff289f4c345b027b2c28f95e826n;
/** The y of the points whose order divides eight: a signature under one of them says nothing of who made it. */
const NOBODYS = new Set([0n, 1n, P - 1n, ORDER_EIGHT, P - ORDER_EIGHT]);

function privateKeyOf(operatorKey) {
  if (typeof operatorKey !== "string" || operatorKey.length === 0) throw new Error("There is no person's key without an operator key");
  const seed = Buffer.from(hkdfSync("sha256", operatorKey, "", DERIVED_FOR, 32));
  return createPrivateKey({ key: Buffer.concat([PRIVATE_KEY_DER, seed]), format: "der", type: "pkcs8" });
}

/** The bytes a text of base64url spells, when it is the one spelling of that many; null otherwise. */
function bytesOf(text, length) {
  if (typeof text !== "string") return null;
  const bytes = Buffer.from(text, "base64url");
  return bytes.length === length && bytes.toString("base64url") === text ? bytes : null;
}

/** The public key of the person who holds `operatorKey`, 43 characters of base64url: their id. */
export function personKeyOf(operatorKey) {
  return createPublicKey(privateKeyOf(operatorKey)).export({ format: "jwk" }).x;
}

/**
 * Whether `value` is spelled as a person's key is, and is none that anybody can
 * sign with. A key has one spelling, so two that differ are two keys. That
 * somebody holds it, only a signature shows.
 */
export function isPersonKey(value) {
  const bytes = bytesOf(value, 32);
  if (!bytes) return false;
  bytes[31] &= 0x7f; // the sign of x; the rest is y, its lowest byte first
  const y = BigInt(`0x${bytes.reverse().toString("hex")}`);
  return y < P && !NOBODYS.has(y);
}

/** Whether a field at any depth is called `__proto__`, which `canonicalJson` would leave out. */
function hidesAField(value) {
  if (value === null || typeof value !== "object") return false;
  return Object.hasOwn(value, "__proto__") || Object.values(value).some(hidesAField);
}

/** What is signed: the kind, and the thing as JSON holds it, whatever the order of its fields. */
function messageOf(kind, doc) {
  if (typeof kind !== "string" || !KIND.test(kind)) throw new Error("What is signed has a kind: small letters, digits and hyphens");
  const text = JSON.stringify(doc);
  const held = text === undefined ? null : JSON.parse(text);
  if (held === null || typeof held !== "object" || Array.isArray(held)) throw new Error("What is signed is an object");
  if (hidesAField(held)) throw new Error("What is signed has no field called __proto__");
  return Buffer.from(`sergio/${kind}/v1\n${canonicalJson(held)}`, "utf-8");
}

/**
 * The signature of `doc`, all of it, by the person who holds `operatorKey`: 86
 * characters of base64url. `kind` says what sort of thing it is, and is signed too.
 */
export function signAs(operatorKey, kind, doc) {
  const key = privateKeyOf(operatorKey);
  return sign(null, messageOf(kind, doc), key).toString("base64url");
}

/**
 * Whether `signature` is that of `doc`, as it is now, by the holder of
 * `personKey`. Never throws: what is checked may come from anybody, and what
 * cannot be read was signed by no one.
 */
export function verifyAs(personKey, kind, doc, signature) {
  try {
    const bytes = bytesOf(signature, 64);
    if (!bytes || !isPersonKey(personKey)) return false;
    const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: personKey }, format: "jwk" });
    return verify(null, messageOf(kind, doc), key, bytes);
  } catch {
    return false;
  }
}
