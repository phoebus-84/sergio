import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  LIBRARY_SIGNATURE_CONTEXT,
  canonicalLibraryPath,
  isLibraryExpiry,
  librarySigningKey,
  signLibraryPath,
  signedLibraryUrl,
} from "../src/library-signature.mjs";

// The worked example of ADR-0071: a client that holds the token makes this
// address itself, and the gateway opens it until its time.
const EXAMPLE = {
  token: "example-token-not-a-real-one",
  path: "/library/tide/output/first%20cut.mp4",
  exp: 1767225600,
  key: "6820432b2ac2c07548290d6c1309ce617818cc2b7ae8e9c9be8800bb255ed5cb",
  sig: "SQueUAx86x14IQuIcu7ptryqCvNQMOZyx8_nCvEu1X8",
};

test("the worked example of ADR-0071 holds", async () => {
  assert.equal(Buffer.from(await librarySigningKey(EXAMPLE.token)).toString("hex"), EXAMPLE.key);
  assert.equal(await signLibraryPath(EXAMPLE.token, EXAMPLE.path, EXAMPLE.exp), EXAMPLE.sig);
  assert.equal(await signedLibraryUrl(EXAMPLE.token, EXAMPLE.path, EXAMPLE.exp), `${EXAMPLE.path}?exp=${EXAMPLE.exp}&sig=${EXAMPLE.sig}`);
});

test("the recipe is HMAC-SHA256 twice, as the ADR writes it with Node's crypto", async () => {
  const key = createHmac("sha256", EXAMPLE.token).update(LIBRARY_SIGNATURE_CONTEXT).digest();
  const sig = createHmac("sha256", key).update(`${EXAMPLE.exp}\n/library/tide/output/first cut.mp4`).digest("base64url");
  assert.equal(sig, EXAMPLE.sig);
});

test("the path signed is decoded once, and an encoding of the same path signs the same", async () => {
  assert.equal(canonicalLibraryPath("/library/tide/output/first%20cut.mp4"), "/library/tide/output/first cut.mp4");
  assert.equal(canonicalLibraryPath("/library/tide/output/first cut.mp4"), "/library/tide/output/first cut.mp4");
  assert.equal(canonicalLibraryPath("/library/%74ide/a.mp4"), "/library/tide/a.mp4");
  assert.equal(canonicalLibraryPath("/library/tide/what%3F%23.mp4"), "/library/tide/what?#.mp4");
  assert.equal(await signLibraryPath(EXAMPLE.token, "/library/tide/output/first cut.mp4", EXAMPLE.exp), EXAMPLE.sig);
});

test("case is part of the path: another case signs another path", async () => {
  assert.equal(canonicalLibraryPath("/library/Tide/a.mp4"), "/library/Tide/a.mp4");
  assert.notEqual(await signLibraryPath(EXAMPLE.token, "/library/Tide/a.mp4", EXAMPLE.exp), await signLibraryPath(EXAMPLE.token, "/library/tide/a.mp4", EXAMPLE.exp));
});

test("a path the mount serves no file at signs nothing", async () => {
  for (const path of [
    "/library/",
    "/library",
    "/other/a.mp4",
    "/library/tide//a.mp4",
    "/library/tide/",
    "/library/./a.mp4",
    "/library/../a.mp4",
    "/library/tide/%2e%2e/x",
    "/library/tide/%2E%2E/x",
    "/library/tide/%2e/x",
    "/library/tide%2f..%2fx",
    "/library/tide%5c..%5cx",
    "/library/tide/a%00.mp4",
    "/library/tide/%E0%A4%A",
    "/library/tide/a.mp4?exp=1",
    "/library/tide/a.mp4#t=1",
  ]) {
    assert.equal(canonicalLibraryPath(path), null, path);
    await assert.rejects(signLibraryPath(EXAMPLE.token, path, EXAMPLE.exp), /not a path/, path);
  }
});

test("an expiry is whole Unix seconds; and a signature needs a token", async () => {
  for (const exp of ["1767225600", "1"]) assert.equal(isLibraryExpiry(exp), true, exp);
  for (const exp of ["", "0", "01767225600", "-1", "1.5", "1e9", " 1", 1767225600]) assert.equal(isLibraryExpiry(exp), false, String(exp));
  await assert.rejects(signLibraryPath(EXAMPLE.token, EXAMPLE.path, "1.5"), /Unix seconds/);
  await assert.rejects(signLibraryPath("", EXAMPLE.path, EXAMPLE.exp), /token/);
});

test("another token or another time signs otherwise", async () => {
  assert.notEqual(await signLibraryPath("another-token", EXAMPLE.path, EXAMPLE.exp), EXAMPLE.sig);
  assert.notEqual(await signLibraryPath(EXAMPLE.token, EXAMPLE.path, EXAMPLE.exp + 1), EXAMPLE.sig);
});
