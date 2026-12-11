# jobs

A kit's tool declared once as a job (ADR-0060), and run unit by unit on any
machine `@av/machines` reaches: this one, a fixed workstation over SSH, or a
rented machine. Nothing in a declaration, and nothing in this package, names
a machine, a provider or a price. The caller (the studio's `pva_run_job`)
chooses the executor and pays for it.

Studio engines (Remotion, Blender, ComfyUI, speech) have their own tools,
which take a `machine`. A job is for the tools a channel brings in its kit,
never a second way to run a studio engine.

## A declaration

A `<name>.job.yaml`, read by the caller (YAML or JSON) and checked by
`parseJob(value, where)`:

```yaml
name: cpu-long
role: heavy-cpu                      # heavy-cpu | heavy-gpu
planner: { unit: cpu-long-video-minute, amount: minutes }
params:                              # string (default) | integer | number | enum
  minutes: { type: number, default: 90, min: 1 }
  preset: { type: enum, values: [fast, slow], default: fast }
install:
  apt: [python3-opencv]              # only on a rented machine; elsewhere checked, never installed
  pip: [numpy]                       # into the job's own venv, anywhere
  downloads: [{ url, to, sha256 }]   # sha256 required on a rented machine
  git: [{ repo, ref, dir }]          # ref a full commit on a rented machine
  kit: ["tools/*.py"]                # files of the kit, from kitRoot
  check: "python3 -c 'import cv2'"
inputs: ["artifacts/**", "!assets/images/unused/**"]
command: "python3 {{kit}}/tools/render.py . {{out}}/x.mp4 --minutes {{minutes}}"
outputs: ["*.mp4"]
parallelism: { processes: auto, cpusPerProcess: 4 }
final: { command: "ffmpeg -i {{staging}}/x.mp4 … {{final}}", output: "{{id}}.mp4" }
```

The comment at the top of `src/jobs.ts` holds every field.

## No value runs as code

A param's value is never pasted into a command. The script assigns it, once
and single-quoted, to a variable of its own, and each `{{param}}` expands
that variable. A placeholder inside quotes is refused.

Bash still runs code from a variable's text in one case: an array element,
`name[…]`, read where bash evaluates a number or a name (`$(( ))`, `(( ))`,
`[[ -gt ]]`, `let`, `${s:offset}`…). So every param has a type, and every
unit's values, and the declaration's defaults, are checked before anything
starts:

- an `integer` or a `number` is digits, within its `min` and `max`;
- an `enum` is one of its plain words;
- a `string` never holds `name[` or NUL, and its placeholder is refused where
  bash evaluates a number or a name. A declaration that wants arithmetic
  declares the param a number.

The final step (`finalCommand`) is made the same way: the staging folder, the
output, the unit's id and its params are variables expanded in quotes.

## Running a batch

`prepareBatch(job, declarationDir, units)` checks a batch's units (the kit
stays inside the folder a declaration may reach, params typed) and
`runJobOn(target, batch, options)` runs it on one executor:

```
probe (cores, CPU quota, GPUs) → lanes for the batch
install | inputs, kit and scripts in a few parallel tar streams → ready
run: `lanes` processes take the units one after the other
| pull: each result back as soon as it is ready, then the unit's log and exit code
→ the run's folder removed (a rented machine is deleted by its caller)
```

A result never overwrites a file here. A file no output glob declares is
staged, never kept. A result cut off in the middle leaves no `.part` file.

Files travel as tar streams written and read in plain Node (`tarStream`,
`TarReader`): ustar, PAX and GNU long names, archives concatenated end to
end, nothing installed here.

## Errors

Every error is a `MachineError` from `@av/machines`, with a `code`.
