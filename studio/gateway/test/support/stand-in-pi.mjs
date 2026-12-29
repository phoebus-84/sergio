#!/usr/bin/env node
// The Pi a gateway on its default backend finds in the tests: it says a
// version and does nothing else, so no model, login or settings of a person
// are ever asked for.
if (process.argv.includes("--version")) console.log("0.84.2");
else {
  console.error("This Pi is a stand-in of the gateway's tests: it does nothing.");
  process.exit(1);
}
