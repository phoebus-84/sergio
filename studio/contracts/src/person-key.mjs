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

/** The bytes a text of base64url spells, when it is the one spelling of that many; null otherwise. */
function bytesOf(text, length) {
  if (typeof text !== "string") return null;
  const bytes = Buffer.from(text, "base64url");
  return bytes.length === length && bytes.toString("base64url") === text ? bytes : null;
}

/**
 * Whether an operator key is one that a person's key may be made of: as the
 * gateway makes it, 32 random bytes in base64url. A public key, or a signature,
 * lets anybody try one guess after another at a key that somebody thought up.
 * Random ones have some thirty characters that differ; none has so few as ten.
 */
const isAsMade = (operatorKey) => bytesOf(operatorKey, 32) !== null && new Set(operatorKey).size > 10;

// The curve of Ed25519 (RFC 8032): -x² + y² = 1 + dx²y², its points as [X, Y, Z, T], x = X/Z, y = Y/Z, xy = T/Z.
const P = 2n ** 255n - 19n;
const L = 2n ** 252n + 27742317777372353535851937790883648493n;
const mod = (n) => ((n % P) + P) % P;
function power(base, exponent) {
  let result = 1n;
  for (let b = mod(base), e = exponent; e > 0n; e >>= 1n) {
    if (e & 1n) result = (result * b) % P;
    b = (b * b) % P;
  }
  return result;
}
const D = mod(-121665n * power(121666n, P - 2n));
const ROOT_OF_MINUS_ONE = power(2n, (P - 1n) / 4n);
function plus([x1, y1, z1, t1], [x2, y2, z2, t2]) {
  const [a, b, c, d] = [mod((y1 - x1) * (y2 - x2)), mod((y1 + x1) * (y2 + x2)), mod(2n * D * t1 * t2), mod(2n * z1 * z2)];
  const [e, f, g, h] = [b - a, d - c, d + c, b + a];
  return [mod(e * f), mod(g * h), mod(f * g), mod(e * h)];
}

/**
 * Whether 32 bytes are a point of the group that keys are in: on the curve, of
 * its prime order, in its one spelling. Under a point of small order anybody
 * can sign, and under a key with one added a signature passes or not by where
 * it is checked: neither says who made it.
 */
function isInTheGroup(bytes) {
  const n = BigInt(`0x${Buffer.from(bytes).reverse().toString("hex")}`);
  // The highest bit is which of the two x it is: a point and its opposite are of one order.
  const y = n & (2n ** 255n - 1n);
  if (y >= P || y === 1n) return false;
  const xx = mod((y * y - 1n) * power(D * y * y + 1n, P - 2n));
  let x = power(xx, (P + 3n) / 8n);
  if (mod(x * x) !== xx) x = mod(x * ROOT_OF_MINUS_ONE);
  if (mod(x * x) !== xx) return false;
  let [sum, point] = [[0n, 1n, 1n, 0n], [x, y, 1n, mod(x * y)]];
  for (let e = L; e > 0n; e >>= 1n) {
    if (e & 1n) sum = plus(sum, point);
    point = plus(point, point);
  }
  return sum[0] === 0n && sum[1] === sum[2];
}

/** Keys found to be of the group, the last ones: it takes a few milliseconds to tell, and a journal has many lines of few people. */
const found = new Set();
const MOST_FOUND = 256;
/** Those remembered now, the oldest first: for its test. */
export const rememberedKeys = () => [...found];

function privateKeyOf(operatorKey) {
  if (!isAsMade(operatorKey)) {
    throw new Error("A person's key is made only of an operator key like those the gateway makes: 43 characters of base64url that spell 32 bytes, and not a few of them repeated. This one is not. The gateway makes one when it starts and its key's file is not there; decisions signed with the key before it are then to be made again");
  }
  const seed = Buffer.from(hkdfSync("sha256", operatorKey, "", DERIVED_FOR, 32));
  return createPrivateKey({ key: Buffer.concat([PRIVATE_KEY_DER, seed]), format: "der", type: "pkcs8" });
}

/** The public key of the person who holds `operatorKey`, 43 characters of base64url: their id. Throws for one that is not as the gateway makes it. */
export function personKeyOf(operatorKey) {
  return createPublicKey(privateKeyOf(operatorKey)).export({ format: "jwk" }).x;
}

/**
 * Whether `value` is a person's key: spelled as one is, and of the group that
 * keys are in. A key has one spelling, so two that differ are two keys. That
 * somebody holds it, only a signature shows.
 */
export function isPersonKey(value) {
  if (found.has(value)) return true;
  const bytes = bytesOf(value, 32);
  if (!bytes || !isInTheGroup(bytes)) return false;
  if (found.size >= MOST_FOUND) found.delete(found.values().next().value);
  found.add(value);
  return true;
}

/** Whether a field at any depth is called `__proto__`, which `canonicalJson` would leave out. */
function hidesAField(value) {
  if (value === null || typeof value !== "object") return false;
  return Object.hasOwn(value, "__proto__") || Object.values(value).some(hidesAField);
}

/** What is signed: the kind, and the thing as JSON holds it, whatever the order of its fields. */
function messageOf(kind, doc) {
  if (typeof kind !== "string" || !KIND.test(kind)) throw new Error("What is signed has a kind: small letters, digits and hyphens");
  const text = JSON.stringify(doc, (_name, value) => {
    if (typeof value === "number" && !Number.isFinite(value)) throw new Error("What is signed has no number that is not one a file can hold");
    return value;
  });
  const held = text === undefined ? null : JSON.parse(text);
  if (held === null || typeof held !== "object" || Array.isArray(held)) throw new Error("What is signed is an object");
  if (hidesAField(held)) throw new Error("What is signed has no field called __proto__");
  return Buffer.from(`sergio/${kind}/v1\n${canonicalJson(held)}`, "utf-8");
}

/**
 * The signature of `doc`, all of it, by the person who holds `operatorKey`: 86
 * characters of base64url. `kind` says what sort of thing it is, and is signed too.
 * Throws for an operator key that is not as the gateway makes one, as `personKeyOf`.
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
