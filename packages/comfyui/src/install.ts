// What a machine the studio installs from nothing (a rented GPU) needs to run
// a batch of declared workflows, and the shell script that installs it.
//
// Nothing about a model is written here: the workflows say which files their
// loaders read (`requires.models`, each with the `url` it downloads from and
// the `folder` under models/ it goes in), which custom node packs they need
// (`requires.packs` as { name, repo, ref }) and which Python packages
// (`requires.pip`). `installPlan` gathers those of the batch's workflows only,
// with the values each run gives, and says everything that is missing at once,
// before any machine is started. `installScript` turns the plan into one bash
// script: ComfyUI cloned at a ref, the models downloaded in parallel while
// ComfyUI and the packs install, the server started on its loopback and
// waited for. The script is idempotent: on a prepared image that already has
// ComfyUI, the packs or the models, it only checks them.
//
// Lessons from the prototype runs (library/.cloud/cloud_gpu.sh, 2026-11-29):
// - `--fast` (fp8/fp16 fast paths on Ada and Blackwell) is the default start;
// - SageAttention is installed when it can be and used only when it imports
//   (Wan runs faster with it; a GPU or wheel without it still runs);
// - a pose workflow (Wan Animate with comfyui_controlnet_aux) must use the
//   torchscript DWPose detector and estimator: the onnx ones fall back to the
//   CPU on a CUDA 12.8 image whose onnxruntime-gpu does not match. That is a
//   choice in the workflow's graph, said in its `rented.notes`.
// The operator's own server is never touched by any of this.

import { requiredModels, GIT_REF, HTTPS_URL, MODEL_FILE, MODEL_FOLDER, PIP_SPEC, type DeclaredWorkflow, type PackRequirement } from "./workflows.js";

export const COMFYUI_REPO = "https://github.com/comfyanonymous/ComfyUI.git";
/**
 * The ComfyUI installed when the machine's role names no comfyRef: a commit,
 * never a branch, so two runs of one batch install the same ComfyUI and an
 * upstream change cannot become a paid failure. To bump it on purpose:
 *   git ls-remote https://github.com/comfyanonymous/ComfyUI master
 * take that commit, run a batch of the shipped workflows on a rented machine,
 * and change it here (the way packages/render-worker/engine.env pins Blender
 * and FFmpeg). Pinned 2026-12-03.
 */
export const DEFAULT_COMFYUI_REF = "9e7bef501473f86a55fa6a2a6b8eb651e0f1ceac";
/** SageAttention's version, pinned like ComfyUI (bump on purpose). */
export const SAGEATTENTION_VERSION = "1.0.6";
export const DEFAULT_LAUNCH_ARGS: readonly string[] = ["--fast"];
export const DEFAULT_INSTALL_PORT = 8188;
/** A full git commit: what a rented machine installs ComfyUI and a pack at (a tag or a branch is whatever it is that day). */
const COMMIT = /^[0-9a-f]{40}$/;
/** Seconds a clone or fetch may take, and a pip install: a stalled network bills a GPU until the run's own limit otherwise. */
export const CLONE_TIMEOUT_SECONDS = 600;
export const PIP_TIMEOUT_SECONDS = 1800;
/** The file the script writes when the server answers; its last line names the commit and the arguments. */
export const INSTALL_DONE = "comfyui-ready";

export interface ModelDownload {
  folder: string;
  /** The name the loader reads, under models/<folder>/. */
  file: string;
  url: string;
  sha256?: string;
  /** The workflows that need it. */
  for: string[];
}

export interface InstallPlan {
  workflows: string[];
  packs: (PackRequirement & { dir: string })[];
  pip: string[];
  models: ModelDownload[];
  /** Everything that keeps the batch from being installed; empty when it can be. */
  problems: string[];
}

export interface InstallEntry {
  /** The workflow's name, for messages. */
  name: string;
  workflow: DeclaredWorkflow;
  /** A run's values: a `model` input given another file than its default is checked against the url. */
  values?: Record<string, unknown>;
}

/** The folder a pack is cloned into: its repository's name. */
export function packDir(repo: string): string {
  return repo.replace(/\/+$/, "").split("/").pop()!.replace(/\.git$/i, "");
}

/** What the batch's workflows need on a machine installed from nothing; every problem at once. */
export function installPlan(entries: readonly InstallEntry[]): InstallPlan {
  const problems: string[] = [];
  const models = new Map<string, ModelDownload>();
  const packs = new Map<string, PackRequirement & { dir: string }>();
  const pip = new Set<string>();
  const names = new Set<string>();
  for (const { name, workflow, values = {} } of entries) {
    names.add(name);
    for (const m of requiredModels(workflow)) {
      const asked = m.inputName !== undefined && typeof values[m.inputName] === "string" ? values[m.inputName] as string : null;
      const file = asked ?? m.file;
      const what = `${name}: ${file ?? `${m.classType}.${m.input}`} (node ${m.node}, ${m.classType}.${m.input})`;
      if (file === null) { problems.push(`${what} names no file`); continue; }
      if (!m.url) { problems.push(`${what} declares no url: a machine installed from nothing cannot download it; add requires.models[].url`); continue; }
      if (!m.sha256) { problems.push(`${what} declares no sha256: a model downloaded to a rented machine is checked against its hash; add requires.models[].sha256`); continue; }
      if (asked !== null && asked !== m.file) {
        problems.push(`${name}: ${m.inputName} = ${asked} is not ${m.file}, the file its url downloads: on a rented machine use the default, or a workflow whose url is that file's`);
        continue;
      }
      if (!MODEL_FILE.test(file)) { problems.push(`${what}: "${file}" is not a file name the installer writes`); continue; }
      if (!m.folder || !MODEL_FOLDER.test(m.folder)) { problems.push(`${what}: no folder under models/`); continue; }
      const key = `${m.folder}/${file}`;
      const known = models.get(key);
      if (known) {
        // Two repositories may carry the same file: the same sha256 is the same file, downloaded once.
        if (known.url !== m.url && !(known.sha256 && known.sha256 === m.sha256)) problems.push(`${key}: ${known.for.join(", ")} and ${name} download it from different urls (give both its sha256 when it is the same file)`);
        else if (!known.for.includes(name)) known.for.push(name);
        continue;
      }
      models.set(key, { folder: m.folder, file, url: m.url, ...(m.sha256 ? { sha256: m.sha256 } : {}), for: [name] });
    }
    for (const p of workflow.requires?.packs ?? []) {
      if (typeof p === "string") {
        problems.push(`${name} needs the custom node pack "${p}", declared by name only: give { "name", "repo", "ref" } in requires.packs to install it on a rented machine`);
        continue;
      }
      const dir = packDir(p.repo);
      if (!HTTPS_URL.test(p.repo) || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(dir)) { problems.push(`${name}: pack ${p.name}: ${p.repo} is not an https git URL`); continue; }
      if (p.ref === undefined) { problems.push(`${name}: pack ${p.name} has no ref: pin a full commit in requires.packs[].ref, a rented machine does not install whatever a branch is that day`); continue; }
      if (!GIT_REF.test(p.ref)) { problems.push(`${name}: pack ${p.name}: ref "${p.ref}" is not a tag, branch or commit`); continue; }
      if (!COMMIT.test(p.ref)) { problems.push(`${name}: pack ${p.name}: ref "${p.ref}" is not a full commit: a rented machine installs a pack at its 40-hex commit (git ls-remote ${p.repo} gives it), never a tag or branch that may move`); continue; }
      const known = packs.get(dir);
      if (known && (known.repo !== p.repo || known.ref !== p.ref)) { problems.push(`pack ${dir}: two workflows of the batch ask for different repositories or refs`); continue; }
      packs.set(dir, { name: p.name, repo: p.repo, ...(p.ref ? { ref: p.ref } : {}), dir });
    }
    for (const spec of workflow.requires?.pip ?? []) {
      if (!PIP_SPEC.test(spec)) problems.push(`${name}: "${spec}" is not a Python package spec`);
      else pip.add(spec);
    }
  }
  return { workflows: [...names], packs: [...packs.values()], pip: [...pip].sort(), models: [...models.values()], problems };
}

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/** A ComfyUI start argument: a flag or a flag's value, nothing a shell would read. */
const LAUNCH_ARG = /^[A-Za-z0-9=._:,+-]+$/;

export interface InstallOptions {
  /** A full commit of ComfyUI (40 hex): default DEFAULT_COMFYUI_REF. */
  comfyRef?: string;
  /** The port the server listens on, on the machine's loopback. */
  port?: number;
  /** ComfyUI's start arguments, beyond --listen and --port. */
  launchArgs?: readonly string[];
  /** Install SageAttention when it can, and use it when it imports. Default true. */
  sageAttention?: boolean;
}

/** The start arguments, checked: each a flag or a value; a launchArgs string split on spaces. */
export function launchArgsOf(value: string | readonly string[] | undefined): string[] {
  const args = value === undefined ? [...DEFAULT_LAUNCH_ARGS] : typeof value === "string" ? value.trim().split(/\s+/).filter(Boolean) : [...value];
  const bad = args.filter((a) => !LAUNCH_ARG.test(a) || a === "--listen" || a === "--port");
  if (bad.length > 0) throw new Error(`ComfyUI start arguments: ${bad.join(" ")} ${bad.length > 1 ? "are" : "is"} not allowed (letters, digits and = . _ : , + -; --listen and --port are the installer's)`);
  return args;
}

/** As a job's download (`@av/jobs`): https at every hop, five of them, and 100 GiB, said to curl and held by the shell where it can. */
const MAX_MODEL_GIB = 100;
const HOLD_CURL = `--proto '=https' --proto-redir '=https' --max-redirs 5 --max-filesize ${MAX_MODEL_GIB * 1024 ** 3}`;

/**
 * The bash script that installs the plan and starts the server on
 * 127.0.0.1:<port>: run with `bash -s` on the machine, its output on stderr,
 * line by line. It exits non-zero, naming what failed, when a model does not
 * download (or its sha256 differs), a pack does not install, or the server
 * does not answer.
 */
export function installScript(plan: InstallPlan, options: InstallOptions = {}): string {
  if (plan.problems.length > 0) throw new Error(`the batch cannot be installed: ${plan.problems.join("; ")}`);
  const ref = options.comfyRef ?? DEFAULT_COMFYUI_REF;
  if (!COMMIT.test(ref)) throw new Error(`comfyRef "${ref}" is not a full commit: a rented machine installs ComfyUI at its 40-hex commit (git ls-remote ${COMFYUI_REPO} gives it), never a tag or branch that may move`);
  const port = options.port ?? DEFAULT_INSTALL_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`port ${port} is not a port`);
  const args = launchArgsOf(options.launchArgs);
  const sage = options.sageAttention !== false;
  const lines = [
    "set -uo pipefail",
    "exec 1>&2",
    "T0=$(date +%s)",
    `say() { echo "[comfyui +$(( $(date +%s)-T0 ))s] $*"; }`,
    "fail() { say \"FAILED: $*\"; exit 1; }",
    "SUDO=$(command -v sudo || true)",
    // a git transfer under 1 kB/s for a minute fails; pip gives up on a socket after a minute; each clone, fetch and pip has its own timeout
    "export GIT_HTTP_LOW_SPEED_LIMIT=1000 GIT_HTTP_LOW_SPEED_TIME=60 PIP_DEFAULT_TIMEOUT=60",
    'ROOT="$HOME/ComfyUI"',
    'PY=$(ls -d /opt/pytorch/bin/python3 2>/dev/null || command -v python3)',
    '[ -x "$HOME/comfy-venv/bin/python" ] || "$PY" -m venv --system-site-packages "$HOME/comfy-venv" || fail "no Python venv"',
    'VPY="$HOME/comfy-venv/bin/python"',
    // FFmpeg for video outputs, beside the rest.
    '( command -v ffmpeg >/dev/null || { $SUDO apt-get -o DPkg::Lock::Timeout=300 update -qq && DEBIAN_FRONTEND=noninteractive $SUDO apt-get -o DPkg::Lock::Timeout=300 install -y -qq ffmpeg; } ) > "$HOME/comfyui-apt.log" 2>&1 &',
    "APT=$!",
    `if [ ! -d "$ROOT/.git" ]; then timeout ${CLONE_TIMEOUT_SECONDS} git clone -q ${quote(COMFYUI_REPO)} "$ROOT" || fail "ComfyUI did not clone"; else timeout ${CLONE_TIMEOUT_SECONDS} git -C "$ROOT" fetch -q origin || true; fi`,
    `git -C "$ROOT" checkout -q ${quote(ref)} || fail "ComfyUI has no ref ${ref.replace(/"/g, "")}"`,
    'say "ComfyUI $(git -C "$ROOT" rev-parse --short HEAD)"',
    // Models: one download each, all at once, while ComfyUI and the packs install.
    "dl() {",
    '  local dest="$ROOT/models/$1/$2"',
    '  mkdir -p "$(dirname "$dest")"',
    // An existing file is kept only when it matches its hash (a half-finished earlier run, or a wrong file on an image, is downloaded again).
    '  if [ -s "$dest" ]; then',
    '    if [ -z "$4" ] || echo "$4  $dest" | sha256sum -c --quiet - >/dev/null 2>&1; then say "model there: $1/$2"; return 0; fi',
    '    say "model there but its sha256 differs, downloading again: $1/$2"; rm -f "$dest"',
    "  fi",
    // A stalled download fails (under 1 MB/s for a minute) instead of billing the GPU until someone notices.
    `  ( ulimit -f ${MAX_MODEL_GIB * 1024 ** 2} 2>/dev/null; curl -sfL --retry 3 --retry-delay 5 --speed-limit 1000000 --speed-time 60 -o "$dest.part" ${HOLD_CURL} "$3" ) || { say "MODEL FAILED: $1/$2"; rm -f "$dest.part"; return 1; }`,
    '  if [ -n "$4" ] && ! echo "$4  $dest.part" | sha256sum -c --quiet - >/dev/null 2>&1; then say "MODEL SHA256 DIFFERS: $1/$2"; rm -f "$dest.part"; return 1; fi',
    '  mv "$dest.part" "$dest" && say "model ok: $1/$2 ($(du -h "$dest" | cut -f1))"',
    "}",
    'DOWNLOADS=""',
    ...plan.models.map((m) => `dl ${quote(m.folder)} ${quote(m.file)} ${quote(m.url)} ${quote(m.sha256 ?? "")} & DOWNLOADS="$DOWNLOADS $!"`),
    `timeout ${PIP_TIMEOUT_SECONDS} "$VPY" -m pip install -q -r "$ROOT/requirements.txt" || fail "ComfyUI's requirements did not install"`,
    ...(sage ? [`timeout ${PIP_TIMEOUT_SECONDS} "$VPY" -m pip install -q sageattention==${SAGEATTENTION_VERSION} >/dev/null 2>&1 || say "no SageAttention wheel here: running without it"`] : []),
    ...plan.packs.flatMap((p) => [
      `D="$ROOT/custom_nodes/"${quote(p.dir)}`,
      `[ -d "$D/.git" ] || timeout ${CLONE_TIMEOUT_SECONDS} git clone -q ${quote(p.repo)} "$D" || fail ${quote(`pack ${p.dir} did not clone`)}`,
      ...(p.ref ? [`git -C "$D" checkout -q ${quote(p.ref)} 2>/dev/null || { timeout ${CLONE_TIMEOUT_SECONDS} git -C "$D" fetch -q origin && git -C "$D" checkout -q ${quote(p.ref)}; } || fail ${quote(`pack ${p.dir} has no ref ${p.ref}`)}`] : []),
      `[ ! -f "$D/requirements.txt" ] || timeout ${PIP_TIMEOUT_SECONDS} "$VPY" -m pip install -q -r "$D/requirements.txt" || fail ${quote(`pack ${p.dir}'s requirements did not install`)}`,
      `say ${quote(`pack ${p.dir} ready`)}`,
    ]),
    ...(plan.pip.length > 0 ? [`timeout ${PIP_TIMEOUT_SECONDS} "$VPY" -m pip install -q ${plan.pip.map(quote).join(" ")} || fail "Python packages did not install"`] : []),
    "MISSING=0",
    "for p in $DOWNLOADS; do wait \"$p\" || MISSING=1; done",
    '[ "$MISSING" = 0 ] || fail "a model did not download"',
    'wait "$APT" || say "FFmpeg did not install (see ~/comfyui-apt.log): video outputs may fail"',
    `ARGS=(--listen 127.0.0.1 --port ${port} ${args.map(quote).join(" ")})`,
    ...(sage ? ['"$VPY" -c "import sageattention" >/dev/null 2>&1 && ARGS+=(--use-sage-attention)'] : []),
    `pkill -f "$ROOT/main.py" >/dev/null 2>&1 || true`,
    'rm -f "$HOME/' + INSTALL_DONE + '"',
    '(setsid nohup "$VPY" "$ROOT/main.py" "${ARGS[@]}" > "$HOME/comfyui.log" 2>&1 < /dev/null &)',
    "for i in $(seq 1 300); do",
    `  curl -s -o /dev/null "http://127.0.0.1:${port}/system_stats" && break`,
    "  sleep 2",
    "done",
    `curl -s -o /dev/null "http://127.0.0.1:${port}/system_stats" || { tail -30 "$HOME/comfyui.log"; fail "ComfyUI did not answer on port ${port}"; }`,
    `echo "$(git -C "$ROOT" rev-parse --short HEAD) \${ARGS[*]}" > "$HOME/${INSTALL_DONE}"`,
    `say "ComfyUI ready: $(cat "$HOME/${INSTALL_DONE}")"`,
    "",
  ];
  return lines.join("\n");
}
