// ---------------------------------------------------------------------------
// A model file in another format
// ---------------------------------------------------------------------------
// python/fbx-to-glb.py imports an FBX in Blender and writes it again as a
// binary glTF, its textures inside: the format every other step reads and
// turns. The body is not turned. The importer unpacks an FBX's textures
// beside the file it reads, so it reads a copy in the output directory.
// ---------------------------------------------------------------------------

import { copyFile, mkdir, open, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { blenderExecutable, probe } from "./index.js";
import { runProcess } from "./process.js";

export interface FbxToGlbRequest {
  /** A binary FBX. */
  fbxPath: string;
  /** A new directory: the copy that is read, Blender's log and the glTF go there. */
  outputDir: string;
}

/** Write an FBX again as a binary glTF; returns where. */
export async function fbxToGlb(
  request: FbxToGlbRequest,
  options: { blenderPath?: string; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<{ glbPath: string }> {
  options.signal?.throwIfAborted();
  const fbxPath = resolve(request.fbxPath);
  const found = await stat(fbxPath).catch(() => null);
  if (!found?.isFile() || found.size === 0) throw new Error(`Missing or empty file: ${fbxPath}`);
  const head = Buffer.alloc(18);
  const file = await open(fbxPath, "r");
  try { await file.read(head, 0, 18, 0); } finally { await file.close(); }
  if (head.toString("latin1") !== "Kaydara FBX Binary") throw new Error(`${fbxPath} is not a binary FBX`);
  const executable = options.blenderPath ?? blenderExecutable();
  const health = probe(executable);
  if (!health.available) throw new Error(health.detail);

  const outputDir = resolve(request.outputDir);
  await mkdir(dirname(outputDir), { recursive: true });
  await mkdir(outputDir);
  const copy = join(outputDir, "model.fbx");
  await copyFile(fbxPath, copy);
  const glbPath = join(outputDir, "model.glb");
  const configPath = join(outputDir, "request.json");
  await writeFile(configPath, JSON.stringify({ fbxPath: copy, glbPath }, null, 2));
  const worker = fileURLToPath(new URL("../python/fbx-to-glb.py", import.meta.url));
  const logPath = join(outputDir, "blender.log");
  try {
    await runProcess(executable, [
      "--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1", "--python", worker, "--", configPath,
    ], { cwd: outputDir, logPath, timeoutMs: options.timeoutMs ?? 300_000, signal: options.signal });
  } catch (error) {
    const log = await readFile(logPath, "utf8").catch(() => "");
    const said = [...log.matchAll(/^RuntimeError: (.+)$/gm)].at(-1)?.[1];
    if (said) throw new Error(said, { cause: error });
    throw error;
  }
  const written = await stat(glbPath).catch(() => null);
  if (!written?.isFile() || written.size === 0) throw new Error("Blender wrote no glTF from the FBX: see its log");
  return { glbPath };
}
