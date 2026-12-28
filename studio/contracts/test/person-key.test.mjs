import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createPublicKey, randomBytes, verify } from "node:crypto";
import { tmpdir } from "node:os";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
import { canonicalJson, signReceipt, verifyReceipt } from "../src/receipt.mjs";
import { rememberedKeys, isPersonKey, personKeyOf, signAs, verifyAs, whyNoPersonKeys } from "../src/person-key.mjs";

// Made for this file, and used nowhere else.
const VECTORS = [
  {
    operatorKey: "wHoexyHZUuTBP8lWBRMDVsGdtZjZKMMvjdfp_MvMmow",
    key: "8-rMId3zatQGm7KlaOgJ1Yx520Xt-MbTb4Hz4op2PGA",
    context: "decision",
    doc: { stageId: "script", decision: "approved", note: "così va bene — ✓", binding: { outputs: [{ path: "a.md", sha256: "b".repeat(64) }], inputs: [] } },
    signature: "JJB7zkuAIRcer8T9MzCMLWDZBEhImohJdxGa4sBj5V6nPYRIsPMsFPZnpVZWITvujlKX6SvpM8aZ7DHdJty5Dg",
  },
  {
    operatorKey: "ACJblS0o9MpOgdUsn59KBZXlStyGPEK6r9yctQWO6HY",
    key: "2StH5Q50OmB_ybL9yF9L_O5H7CoYFdT7EjvtR4wH-U4",
    context: "journal-line",
    doc: { id: "evt_1", data: { "10": "ten", "9": "nine", cost: 0.1, none: null, on: true }, list: [3, 1, 2] },
    signature: "AL3VTjJ_AnhQJKX800q-Wv4CUmyBb4epL-KEFRpre6nju7ak-CRoeabk32y4WnUq8-Y6u3-80BgcqwMsUj2sAg",
  },
];

/**
 * Keys that are a true one with a point of small order added, each with a
 * signature of MIXED_DOC by whoever holds the scalar: Ed25519 alone takes them.
 */
const MIXED_DOC = { decision: "approved" };
const MIXED = [
 [
  "eiNtFp8lMiIUEDKDAhzmI0FW9IEVDr9X6ktw3cobn1I",
  "wKZReB4a1QmDZt_GGedJ_B3JzzBFa-MyycJPbXt3QoMbaL7bB7vfgT5XPuTiVZNAJupaUJsFI7mlRCI8h9fqDw"
 ],
 [
  "4Vu1239eJ2BbjEbHyqaqKd9K9eMFaaVRjvYY2LYW3Fg",
  "ZQdCmFWJCXh61EvKy5cG_27Xie6gQmj2OXKDnhDAyT5jviQ-jvJdYWG1EtDIrhYldXKPnUkI09h567fTVs0WBA"
 ],
 [
  "KXLGrvC40n-9dbyaKqp8SVFcNKigH9gFPmr4mCd8NmA",
  "oRDCga43QE3vnN3_JWG3Do8xpa6lfqz9pjRqHNrA1ce17-L_IVnIbpjwd3elbOWaoMth97_0t-G-sOwLdYMxDQ"
 ],
 [
  "V8aOK6jiZxeozMuA_-gclNuoDIqW2B39ZCwnjyvFgfQ",
  "G-7WsCxdL1fD0pB5ZkKKacE-8cXe59wVGzMKIm-lOwlY1TF5ab5ubHsE4J3KEYGI06elNhPgAc8jDImSDuYFDw"
 ],
 [
  "c9yS6WDazd3r7818_eMZ3L6pC37q8UCoFbSPIjXkYK0",
  "wXzjy3-R55ClmByIF0Wu7qgQYVkLF16fkU7qCU2xJ5l29kU6wKGpOb1Rl8ZX-OnISs8qrWSBkRZRhUhdFc9WAQ"
 ],
 [
  "DKRKJICh2J-kc7k4NVlV1iC1Chz6llqucQnnJ0npI6c",
  "u9JXtcBNe1boalZdh5nQfh2esC0YLTwLG_2O6lwtMaiT-noHfJfnDh3nPiobfPBUzZtqgiDZaN1Ir1nKBpjsDQ"
 ],
 [
  "xI05UQ9HLYBCikNl1VWDtq6jy1df4Cf6wZUHZ9iDyZ8",
  "iu_D92uKRdgKFGxk7BxUIDVaR-Iglz16DbgYKiFZhx6JyHUNhwDoDlwdYjqkVfqqa3Ji6AhBssb9sLu4mbx9Cw"
 ]
];

const MODULE = fileURLToPath(new URL("../src/person-key.mjs", import.meta.url));
const mine = () => randomBytes(32).toString("base64url");
const doc = () => ({ stageId: "script", decision: "approved", at: "2026-12-27T10:00:00.000Z" });

/** Each of the 43 characters' last one holds two bits that no byte takes: the spellings that decode to the same bytes. */
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const respelled = (text) => text.slice(0, -1) + ALPHABET[ALPHABET.indexOf(text.at(-1)) ^ 1];

describe("a person's key", () => {
  it("is the one its operator key gives, always", () => {
    for (const { operatorKey, key } of VECTORS) assert.equal(personKeyOf(operatorKey), key);
  });

  it("is another for another operator key, and shows nothing of it", () => {
    const [a, b] = [mine(), mine()];
    assert.notEqual(personKeyOf(a), personKeyOf(b));
    assert.notEqual(personKeyOf(a), a);
    assert.match(personKeyOf(a), /^[A-Za-z0-9_-]{43}$/);
    assert.ok(isPersonKey(personKeyOf(a)));
  });

  it("is not made of no operator key", () => {
    for (const none of ["", undefined, null, 3, Buffer.alloc(32)]) {
      assert.throws(() => personKeyOf(none), /43 characters/);
      assert.throws(() => signAs(none, "decision", doc()), /43 characters/);
    }
  });

  it("is made only of an operator key as the gateway makes one, and says how to get it; the receipts of any other go on", () => {
    const all = mine();
    for (const short of ["a", "correct horse battery staple", all.slice(1), `${all}A`, `${all}=`, randomBytes(32).toString("hex"), "a".repeat(42) + "E", respelled(all), "A".repeat(43)]) {
      for (const ask of [() => personKeyOf(short), () => signAs(short, "decision", doc())]) {
        assert.throws(ask, (error) => /43 characters/.test(error.message) && /gateway/.test(error.message) && !error.message.includes(short.length > 1 ? short : "\u0000"));
      }
      const receipt = signReceipt({ stageId: "script", decision: "approved", origin: "human" }, short);
      assert.ok(verifyReceipt(receipt, short));
    }
  });

  it("is a point of the curve's own group, and no other that a signature may pass under", () => {
    for (const [key, signature] of MIXED) {
      const raw = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: key }, format: "jwk" });
      assert.ok(verify(null, Buffer.from('sergio/decision/v1\n{"decision":"approved"}'), raw, Buffer.from(signature, "base64url")), key);
      assert.equal(isPersonKey(key), false, key);
      assert.equal(verifyAs(key, "decision", MIXED_DOC, signature), false, key);
    }
    // No point of the curve at all: half of what is spelled as a key.
    assert.equal(isPersonKey(Buffer.from([2, ...Array(31).fill(0)]).toString("base64url")), false);
    for (let i = 0; i < 20; i++) assert.ok(isPersonKey(personKeyOf(mine())));
  });

  it("is remembered once found to be one, the last 256 and no more", () => {
    const keys = Array.from({ length: 257 }, () => personKeyOf(mine()));
    for (const key of keys) assert.ok(isPersonKey(key));
    assert.equal(rememberedKeys().length, 256);
    assert.deepEqual(rememberedKeys(), keys.slice(1));
    for (const other of [respelled(keys[1]), MIXED[0][0], "", null]) assert.equal(isPersonKey(other), false);
    assert.deepEqual(rememberedKeys(), keys.slice(1));
    assert.ok(isPersonKey(keys[0]));
  });

  it("has one spelling", () => {
    const key = personKeyOf(mine());
    assert.deepEqual(Buffer.from(respelled(key), "base64url"), Buffer.from(key, "base64url"));
    for (const other of [respelled(key), `${key}=`, ` ${key}`, `${key}\n`, key.slice(1), `${key}A`]) assert.equal(isPersonKey(other), false, JSON.stringify(other));
    for (const other of [null, undefined, 3, {}, [key], ""]) assert.equal(isPersonKey(other), false);
  });

  // The points of the curve whose order divides eight, each with either sign, and the numbers past the field's prime.
  const P = 2n ** 255n - 19n;
  const ORDER_EIGHT = BigInt(`0x${Buffer.from("26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05", "hex").reverse().toString("hex")}`);
  const spelled = (y, sign) => {
    const bytes = Buffer.from((y | (sign ? 1n << 255n : 0n)).toString(16).padStart(64, "0"), "hex").reverse();
    return bytes.toString("base64url");
  };
  it("is never one that anybody can sign with", () => {
    for (const y of [0n, 1n, P - 1n, ORDER_EIGHT, P - ORDER_EIGHT, P, P + 1n, P + 2n, 2n ** 255n - 1n]) {
      for (const sign of [false, true]) assert.equal(isPersonKey(spelled(y, sign)), false, `${y} ${sign}`);
    }
    const forAll = Buffer.alloc(64);
    forAll[0] = 1;
    assert.equal(verifyAs(spelled(1n, false), "decision", doc(), forAll.toString("base64url")), false);
  });
});

describe("what a person signs", () => {
  it("has the signature it had", () => {
    for (const { operatorKey, key, context, doc: signed, signature } of VECTORS) {
      assert.equal(signAs(operatorKey, context, signed), signature);
      assert.ok(verifyAs(key, context, signed, signature));
    }
  });

  it("is checked with the public key alone, in any order of its fields and after a trip through a file", () => {
    const secret = mine();
    const signature = signAs(secret, "decision", { a: 1, b: { d: 2, c: [1, { f: 1, e: 2 }] } });
    assert.ok(verifyAs(personKeyOf(secret), "decision", JSON.parse('{"b":{"c":[1,{"e":2,"f":1}],"d":2},"a":1}'), signature));
  });

  it("is signed as a file will hold it", () => {
    const secret = mine();
    const said = { at: new Date(0), left: undefined, many: [undefined, 1.5, -0], text: "\ud800" };
    assert.ok(verifyAs(personKeyOf(secret), "decision", JSON.parse(JSON.stringify(said)), signAs(secret, "decision", said)));
  });

  it("holds for nothing else: a field changed, added or taken away, another person, another kind", () => {
    const secret = mine();
    const key = personKeyOf(secret);
    const signature = signAs(secret, "decision", doc());
    assert.ok(verifyAs(key, "decision", doc(), signature));
    assert.equal(verifyAs(key, "decision", { ...doc(), decision: "rejected" }, signature), false);
    assert.equal(verifyAs(key, "decision", { ...doc(), more: null }, signature), false);
    assert.equal(verifyAs(key, "decision", { stageId: "script", decision: "approved" }, signature), false);
    assert.equal(verifyAs(personKeyOf(mine()), "decision", doc(), signature), false);
    assert.equal(verifyAs(key, "comment", doc(), signature), false);
  });

  it("holds every name a line can have, __proto__ too", () => {
    const secret = mine();
    const key = personKeyOf(secret);
    const plain = signAs(secret, "decision", { a: 1 });
    assert.equal(verifyAs(key, "decision", JSON.parse('{"a":1,"__proto__":{"b":2}}'), plain), false);
    assert.equal(verifyAs(key, "decision", JSON.parse('{"a":1,"c":[{"__proto__":3}]}'), signAs(secret, "decision", { a: 1, c: [{}] })), false);
    assert.throws(() => signAs(secret, "decision", JSON.parse('{"__proto__":3}')), /__proto__/);
  });

  it("has no number that a file cannot hold: one too large for any is not signed, nor passes for a null", () => {
    const secret = mine();
    const key = personKeyOf(secret);
    for (const number of [Infinity, -Infinity, NaN]) assert.throws(() => signAs(secret, "decision", { a: [{ b: number }] }), /number/);
    const signature = signAs(secret, "decision", { cost: null });
    assert.ok(verifyAs(key, "decision", JSON.parse('{"cost":null}'), signature));
    assert.equal(verifyAs(key, "decision", JSON.parse('{"cost":1e400}'), signature), false);
  });

  it("is a thing with fields, of a kind that is named", () => {
    const secret = mine();
    for (const other of [null, undefined, 3, "text", [1], () => 1, new Date(0)]) assert.throws(() => signAs(secret, "decision", other), /an object/);
    for (const other of ["", undefined, "a\nb", "A b", 3]) assert.throws(() => signAs(secret, other, doc()), /kind/);
  });

  it("has one spelling of its signature", () => {
    const secret = mine();
    const signature = signAs(secret, "decision", doc());
    assert.match(signature, /^[A-Za-z0-9_-]{86}$/);
    for (const other of [respelled(signature), `${signature}==`, ` ${signature}`, signature.slice(1), Buffer.from(signature, "base64url").toString("hex")]) {
      assert.equal(verifyAs(personKeyOf(secret), "decision", doc(), other), false, other);
    }
  });

  it("is never an error to check, whatever is sent", () => {
    const secret = mine();
    const key = personKeyOf(secret);
    const signature = signAs(secret, "decision", doc());
    const deep = JSON.parse(`${'{"a":'.repeat(3000)}1${"}".repeat(3000)}`);
    let deeper = {};
    for (let i = 0; i < 200_000; i++) deeper = { deeper };
    const loop = {};
    loop.loop = loop;
    for (const other of [null, undefined, 3, "x", [], deep, deeper, loop, { big: 1n }, { get at() { throw new Error("no"); } }]) {
      assert.equal(verifyAs(key, "decision", other, signature), false);
    }
    for (const other of [null, undefined, 3, {}, ""]) {
      assert.equal(verifyAs(other, "decision", doc(), signature), false);
      assert.equal(verifyAs(key, "decision", doc(), other), false);
      assert.equal(verifyAs(key, other, doc(), signature), false);
    }
  });
});

describe("the bytes that are signed", () => {
  // For whoever checks a signature with a program of their own: the text of a document, and what of it is signed.
  const documents = JSON.parse(readFileSync(new URL("../fixtures/signed-bytes.json", import.meta.url), "utf-8"));
  const says = "sergio/decision/v1\n";
  const operatorKey = mine();
  const publicKey = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: personKeyOf(operatorKey) }, format: "jwk" });
  /** Whether what `doc` was signed as is `text`, by Ed25519 alone. */
  const signedAs = (doc, text) => verify(null, Buffer.from(says + text, "utf-8"), publicKey, Buffer.from(signAs(operatorKey, "decision", doc), "base64url"));

  it("are the kind's line and the document, in one form", () => {
    assert.equal(documents.length, 20);
    for (const { what, document, signed } of documents) assert.ok(signedAs(JSON.parse(document), signed), what);
  });

  it("read again, are the same document, signed as the same bytes", () => {
    // What a document is made of, from a seed of its own: the same ones each time.
    let seed = 20261227;
    const next = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
    const TEXTS = ["", "a", "Z", "é", "e\u0301", "\u{1F600}", "\uffee", "\ud83d", "\u2028", "\"", "\\", "\n", "\u0000", "10", "9", "01", "-1", "4294967295", "toString"];
    const NUMBERS = [0, -0, 1, -1, 0.1, 1e21, 1e-7, 2 ** 53, 1.7976931348623157e308, 5e-324];
    const text = () => Array.from({ length: next(3) }, () => TEXTS[next(TEXTS.length)]).join("");
    const value = (depth) => [text, () => NUMBERS[next(NUMBERS.length)], () => null, () => next(2) === 1,
      () => Array.from({ length: next(4) }, () => value(depth - 1)), () => object(depth - 1)][next(depth > 0 ? 6 : 4)]();
    const object = (depth) => Object.fromEntries(Array.from({ length: next(6) }, () => [text(), value(depth)]));
    for (let i = 0; i < 300; i++) {
      const doc = object(3);
      const form = canonicalJson(JSON.parse(JSON.stringify(doc)));
      assert.ok(signedAs(doc, form), form);
      assert.equal(canonicalJson(JSON.parse(form)), form);
      assert.ok(signedAs(JSON.parse(form), form), form);
    }
  });
});

describe("the runtimes the engine runs under", () => {
  const bun = process.env.AV_TEST_BUN ?? "bun";
  const program = `const { isPersonKey, personKeyOf, signAs, verifyAs } = await import(${JSON.stringify(pathToFileURL(path.resolve(MODULE)).href)});
    const vectors = ${JSON.stringify(VECTORS)};
    console.log(JSON.stringify({ bun: Boolean(process.versions.bun), mixed: ${JSON.stringify(MIXED)}.filter(([key, signature]) => isPersonKey(key) || verifyAs(key, "decision", ${JSON.stringify(MIXED_DOC)}, signature)).length, said: vectors.map((v) =>
      ({ key: personKeyOf(v.operatorKey), signature: signAs(v.operatorKey, v.context, v.doc), holds: verifyAs(v.key, v.context, v.doc, v.signature) })) }));`;
  const expected = VECTORS.map(({ key, signature }) => ({ key, signature, holds: true }));
  const hasBun = spawnSync(bun, ["--version"], { cwd: tmpdir() }).status === 0;
  for (const runtime of ["node", "bun"]) {
    it(`${runtime} gives the same pair and the same signature`, { skip: runtime === "bun" && !hasBun ? "no bun on this machine" : false }, () => {
      const [command, args] = runtime === "bun" ? [bun, ["-e", program]] : [process.execPath, ["--input-type=module", "-e", program]];
      const run = spawnSync(command, args, { cwd: tmpdir(), encoding: "utf-8" });
      assert.equal(run.status, 0, run.stderr);
      assert.deepEqual(JSON.parse(run.stdout), { bun: runtime === "bun", mixed: 0, said: expected });
    });
  }
});

describe("a runtime that has not what persons' keys need", () => {
  // Each a way in which one was found wanting, or could be: made so before the module is first used.
  const WRONG = {
    "lacks the derivation": "delete crypto.hkdfSync;",
    "gives everybody one same key": "const was = crypto.createPublicKey; crypto.createPublicKey = (...given) => { const key = was(...given); return given[0]?.key ? key : { export: () => ({ x: 'A'.repeat(43) }) }; };",
    "signs otherwise": "crypto.sign = () => Buffer.alloc(64);",
    "knows no good signature": "crypto.verify = () => false;",
    "takes any signature": "crypto.verify = () => true;",
  };
  for (const [what, wrong] of Object.entries(WRONG)) it(`is refused by a sentence, and gives no key and no answer: one that ${what}`, () => {
    const program = `import crypto from "node:crypto"; ${wrong}
      const { personKeyOf, signAs, verifyAs, whyNoPersonKeys } = await import(${JSON.stringify(pathToFileURL(path.resolve(MODULE)).href)});
      const said = [() => personKeyOf(${JSON.stringify(VECTORS[0].operatorKey)}), () => signAs(${JSON.stringify(VECTORS[0].operatorKey)}, "decision", {}), () => verifyAs(${JSON.stringify(VECTORS[0].key)}, "decision", {}, "x")]
        .map((ask) => { try { return ["answered", ask()]; } catch (error) { return [error.code, error.message]; } });
      console.log(JSON.stringify([whyNoPersonKeys(), said]));`;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", program], { cwd: tmpdir(), encoding: "utf-8" });
    assert.equal(run.status, 0, run.stderr);
    const [why, said] = JSON.parse(run.stdout);
    assert.ok(why.startsWith(`Node.js ${process.versions.node} cannot be used for persons' keys: `), why);
    assert.match(why, /They need Node\.js 22 or later, or Bun 1\.4\.5 or later/);
    assert.deepEqual(said, Array(3).fill(["NO_PERSON_KEYS", why]));
  });
  it("is none that these tests run in", () => assert.equal(whyNoPersonKeys(), null));
});
