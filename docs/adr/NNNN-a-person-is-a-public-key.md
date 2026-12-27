# ADR-NNNN: A person is a public key, made from their operator key

## Status

Proposed; accepted when the change that implements it is merged. Builds on
[ADR-0045](0045-a-channel-is-its-own-repository.md) and
[ADR-0070](0070-what-is-edited-through-the-gateway-is-journaled.md), which left a
key for each person open.

## Context

A person's decision is authenticated with an HMAC of the operator key
(`receipt.mjs`). Only who holds that key can check it, and it does not say whose
it is. Several people who work on copies of one channel need to tell each other's
decisions apart, and to check them without holding each other's key.

## Decision

1. **The operator key gives a pair of keys, always the same.** The private one's 32
   bytes are HKDF-SHA256 of the operator key's text, as it is in its file without
   the space around it, with no salt and `sergio/person-key/v1` as the information.
   The pair is Ed25519's (RFC 8032). There is no second secret to keep, and nothing
   for a person to do.
2. **The public key is the person's id**: its 32 bytes in base64url, 43 characters.
   It cannot name another's key, and what is signed is checked with the id alone.
3. **What is signed** is the text `sergio/<kind>/v1`, a line feed, and the document
   as canonical JSON. The kind says what sort of thing it is, so a signature of one
   kind is none of another. Canonical is:
   - the document as a JSON file holds it, in UTF-8, with no space and no line end;
   - names, at every depth, in the order JavaScript gives them: whole numbers first,
     ascending, then the others by their UTF-16 code units; lists as they are;
   - numbers and escapes as `JSON.stringify` writes them. A number is a double: one
     that is none, or too large for one, is refused;
   - texts as they are: no Unicode form is made another;
   - no field called `__proto__`: refused.
4. **One spelling, one group.** A key and a signature have one spelling each. A key
   is a point of the curve's prime-order group; any other is refused wherever a
   signature is checked, since a signature under it does not say who made it.
5. **Not every operator key gives a person's key.** What is asked of one: 43
   characters of base64url that spell 32 bytes, in their one spelling, with more than
   10 different characters among them. The gateway makes its own of 32 random bytes,
   which passes. That a key set by hand is random is not known: only that it is not
   short, nor of a few characters repeated. A public key or a signature lets anybody
   try guesses at the key behind it, and a short one, thought up by somebody, can be
   guessed. A
   person with such a key lets the gateway make one: it does when it starts and the
   key's file is not there. The gateway goes on working with a key set by hand, and
   signs and checks decisions with it as before.
6. **Neither the derivation nor the signed form can change** without changing every
   person's id, or losing every signature. Another form is another version, beside
   this one. Fixed values hold both, under Node and under bun
   (`studio/contracts/test/person-key.test.mjs`).

## Consequences

- The same person on two computers uses the same operator key. Another operator key
  is another person: whoever replaces theirs has another id.
- **What is not there yet.** Nothing in the engine signs with this key or asks for a
  person's id: no line, decision or answer is other than it was. There is no list of
  the people a channel trusts, and nothing reads one.
- **What it does not hold.** A signature says which key made it: not when, nor whose
  the key is. Whoever can read the operator key's file can sign with it.
