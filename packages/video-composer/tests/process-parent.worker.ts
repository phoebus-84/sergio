// A process that runs another, tied to it, for process-parent.test.ts: killed
// by the test, the other must end with it.
//   <file>    where the other writes its process id

import { runProcess } from "../src/process-runner.js";

await runProcess("sh", ["-c", 'echo $$ > "$0.part"; mv "$0.part" "$0"; while :; do sleep 0.05; done', process.argv[2]!], { endsWithParent: true });
