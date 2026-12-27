// Preloaded (NODE_OPTIONS=--import=…) into a test and every Node it starts:
// writes down each folder and file under READS_UNDER that is opened, in
// READS_LOG, whoever asked.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";

const under = process.env.READS_UNDER;
const append = fs.appendFileSync;
const said = (path) => {
  const text = path instanceof URL ? fileURLToPath(path) : String(path);
  if (text.startsWith(under)) append(process.env.READS_LOG, `${text}\n`);
};
for (const [of, names] of [
  [fs, ["readdirSync", "readFileSync", "openSync", "opendirSync", "readdir", "readFile", "open", "opendir", "createReadStream"]],
  [fs.promises, ["readdir", "readFile", "open", "opendir"]],
]) {
  for (const name of names) {
    const real = of[name];
    of[name] = function (path, ...rest) {
      said(path);
      return real.call(this, path, ...rest);
    };
  }
}
syncBuiltinESMExports();
