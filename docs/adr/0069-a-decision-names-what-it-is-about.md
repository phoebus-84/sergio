# ADR-0069: A decision on a stage names what it is about, and older engines do not read it

## Status

Proposed; accepted when the change that implements it (#215) is merged. Decides no
more than what the code now does. Adds one signed field to the gate review record,
which [ADR-0017](0017-contracts-are-versioned-in-a-dedicated-module.md) versions with
the contracts.

## Context

A person's approval or rejection was signed on the stage's take as it was when the
decision arrived, not as it was when the person looked at it. Between the two, the
agent could write a file again, or another attempt could become the take, and the
signature went on bytes nobody had seen (#215).

## Decision

**A decision may name what it is about, `reviewOf`: the selected take's attempt and
a digest of its files. The service compares it, under the stage's lock, with the
files as they are, and writes nothing when they differ. The record keeps it, signed;
a decision that named nothing records `reviewOf: null`.**

- `status` and the takes' listing give a stage's `reviewOf`; approve and reject take
  it back. A mismatch is refused (`reasonCode: "changed"`, a 409 at the gateway) with
  the value of what is there now. `status` reads every file of a take that waits for its review, each
  hashed once and again only when its stamp moves, so it names what the service
  compares with.
- `reviewOf` is one of the receipt's signed fields. A record without the field (every
  decision recorded before, and every request) verifies as it did.

## Consequences

- **An older engine reading the same library** does not verify a human decision
  recorded by this one. Its receipt signs eight fields where the older one signs
  seven, and `null` is signed, not dropped: the older reader computes another
  signature and reads the decision as `invalidated` ("the human decision's signature
  does not verify"). The approved stage reads as waiting for its review again, and
  the stages after it are held. It fails closed: nothing is approved that was not.
  An older contracts module that validates the record against its schema refuses it
  (`GateReview` is closed, and does not know the field).
- **There is no way back** short of deciding again: a person approves (or rejects)
  the stage again with the older engine, which records a decision it can verify.
  Moving a library back to an older engine after a decision has been made with this
  one costs that.
- A rejection signed by this engine reads, to an older one, as an invalid decision
  rather than a rejection: the stage waits for its review instead of being rejected.

**Left open.** A version of the receipt that an older engine would recognise as one
it cannot read, rather than as a bad signature.
