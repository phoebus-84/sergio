// For the tests of what goes on beside another process of the engine: one that,
// each time it is told, moves a folder of the channel `d` from `x` to `y` or
// back, as a person does through the gateway, and says so once it has.

import { join } from "node:path";
import { moveFile } from "../../src/file-history.mjs";

const [, , root] = process.argv;
const history = { root, levelDir: join(root, "d"), unit: null, origin: "human", writer: "gateway" };
let at = "x";
process.on("message", async () => {
  const to = at === "x" ? "y" : "x";
  const { outcome } = await moveFile(history, { from: at, to });
  if (outcome === "moved") at = to;
  process.send(outcome);
});
process.send("ready");
