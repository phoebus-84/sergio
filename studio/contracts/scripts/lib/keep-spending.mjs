// For journal-aside.test.mjs: put money aside in the ledger of the unit at the
// folder given, one line after another, until told to stop; then say which.

import { reserveSpend } from "../../src/budget.mjs";

let isOn = true;
process.stdin.once("data", () => { isOn = false; });
const made = [];
console.log("ready");
while (isOn) {
  const answer = await reserveSpend(process.argv[2], { episode: { channel: "lessons", series: "physics", episode: "one" }, capability: "image.generate", provider: "fal", estimate: { currency: "USD", micros: 5 } });
  if (answer.ok) made.push(answer.reserveId);
  await new Promise((resolve) => setTimeout(resolve, 20));
}
console.log(JSON.stringify(made));
process.stdin.destroy();
