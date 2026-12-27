import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
import { isPersonKey, personKeyOf, signAs, verifyAs } from "../src/person-key.mjs";

// Made for this file, and used nowhere else.
const VECTORS = [
  {
    operatorKey: "throwaway-operator-key-for-the-tests-only-1",
    key: "DYOFlEqwwrRMRyN3SvJeBdEBcafBjGATMMu-K-qGWcI",
    context: "decision",
    doc: { stageId: "script", decision: "approved", note: "così va bene — ✓", binding: { outputs: [{ path: "a.md", sha256: "b".repeat(64) }], inputs: [] } },
    signature: "LV3mPAVoqHykjZKcJ7mtHcIcOHI3uL_xHze1Zd6LzRXcRfKHR5Ej5Le2gyEkeO0AsuPogzbAy_8jvU-MwOmIDw",
  },
  {
    operatorKey: "throwaway-operator-key-for-the-tests-only-2",
    key: "OwAihnMs66pQLpOzeBP3y42Z1n9lu9orMJJXwHOv8N0",
    context: "journal-line",
    doc: { id: "evt_1", data: { "10": "ten", "9": "nine", cost: 0.1, none: null, on: true }, list: [3, 1, 2] },
    signature: "ICjEnCBttjEDz8-8c9cAx4yn_tIDPWbIeVItz2P4KYer2DVBND3ZvJNlUGhgbXORE74NP03pMXYK35Fv1M98Bw",
  },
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
      assert.throws(() => personKeyOf(none), /without an operator key/);
      assert.throws(() => signAs(none, "decision", doc()), /without an operator key/);
    }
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
    const said = { at: new Date(0), left: undefined, many: [undefined, NaN, -0], text: "\ud800" };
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

describe("the runtimes the engine runs under", () => {
  const bun = process.env.AV_TEST_BUN ?? "bun";
  const program = `const { personKeyOf, signAs, verifyAs } = await import(${JSON.stringify(pathToFileURL(path.resolve(MODULE)).href)});
    const vectors = ${JSON.stringify(VECTORS)};
    console.log(JSON.stringify({ bun: Boolean(process.versions.bun), said: vectors.map((v) =>
      ({ key: personKeyOf(v.operatorKey), signature: signAs(v.operatorKey, v.context, v.doc), holds: verifyAs(v.key, v.context, v.doc, v.signature) })) }));`;
  const expected = VECTORS.map(({ key, signature }) => ({ key, signature, holds: true }));
  const hasBun = spawnSync(bun, ["--version"], { cwd: tmpdir() }).status === 0;
  for (const runtime of ["node", "bun"]) {
    it(`${runtime} gives the same pair and the same signature`, { skip: runtime === "bun" && !hasBun ? "no bun on this machine" : false }, () => {
      const [command, args] = runtime === "bun" ? [bun, ["-e", program]] : [process.execPath, ["--input-type=module", "-e", program]];
      const run = spawnSync(command, args, { cwd: tmpdir(), encoding: "utf-8" });
      assert.equal(run.status, 0, run.stderr);
      assert.deepEqual(JSON.parse(run.stdout), { bun: runtime === "bun", said: expected });
    });
  }
});
