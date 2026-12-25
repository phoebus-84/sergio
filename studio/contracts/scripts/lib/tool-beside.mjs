// For the tests of two processes of the engine on one library: a tool's own
// process, which does one thing at a time as it is told, and says when it has
// looked and when it has ended. Between the two, whoever told it does its own.

import { join } from "node:path";
import { agentsProcess, askedThrough, atTheDoors } from "../../src/doors.mjs";
import { writeFiles } from "../../src/file-history.mjs";
import { putFile } from "../../src/guarded-write.mjs";
import { folderNow } from "../../src/folder-now.mjs";

const [, , root] = process.argv;
agentsProcess();

/** Told that it has looked, and going on once it is told to. */
let goOn;
const looked = () => new Promise((resolve) => {
  goOn = resolve;
  process.send("looked");
});

const WAYS = {
  /** The helper, by the look its tool's call took. */
  helper: (file, content) => askedThrough({ by: "agent", entry: "a tool" }, () => atTheDoors(root, async () => {
    await looked();
    putFile(join(root, file), content);
  })),
  /** The history function, which looks for itself, under the file's lock. */
  history: async (file, content) => {
    const [project, ...rest] = file.split("/");
    let asked = false;
    const answer = await writeFiles({ root, levelDir: join(root, project), unit: null, origin: "agent", writer: "pi" }, [{ path: rest.join("/"), content: Buffer.from(content) }], {
      allow: async () => {
        if (!asked) await looked();
        asked = true;
        return null;
      },
    });
    if (answer.outcome !== "written") throw Object.assign(new Error(answer.outcome), { code: answer.outcome });
  },
  /** What works for a while in a folder, and looks again before it writes there. */
  worker: (file, content) => askedThrough({ by: "agent", entry: "a tool" }, () => atTheDoors(root, async () => {
    const dir = join(root, file, "..");
    const here = folderNow(dir);
    await looked();
    await here(() => putFile(join(root, file), content));
  })),
};

process.on("message", ({ go, way, file, content }) => {
  if (go) return goOn();
  WAYS[way](file, content).then(() => process.send({ ended: "written" }), (error) => process.send({ ended: error.code ?? error.message }));
});
process.send("ready");
