// Loaded before a gateway in a process of its own (gateway-apart.ts): says in
// `read.json`, beside its library, how many times it made a text of so many bytes at
// once, and how many times it read a file as long whole.
const fs = require("node:fs");
const path = require("node:path");

const LONG = 200_000;
const box = process.argv[2];
const read = { texts: 0, files: 0 };
const { toString } = Buffer.prototype;
const { writeFileSync } = fs;
const say = (what) => {
  read[what] += 1;
  writeFileSync(path.join(box, "read.json"), JSON.stringify(read));
};
Buffer.prototype.toString = function (...given) {
  if (this.length >= LONG && [undefined, "utf-8", "utf8"].includes(given[0])) say("texts");
  return toString.apply(this, given);
};
const handle = fs.promises.open(__filename).then(async (one) => {
  const shared = Object.getPrototypeOf(one);
  await one.close();
  const { readFile } = shared;
  shared.readFile = async function (...given) {
    const bytes = await readFile.apply(this, given);
    if (bytes.length >= LONG) say("files");
    return bytes;
  };
});
void handle;
