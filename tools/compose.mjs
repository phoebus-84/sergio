#!/usr/bin/env node
// ---------------------------------------------------------------------------
// Composition at installation time.
//
// The studio is not one program. It is a set of pieces, some of which are
// useful on their own (packages/*) and some of which only make sense together
// (studio/*). This script resolves a profile from compose.config.json into a
// concrete, checked composition and writes composed.json.
//
// composed.json is the answer to "what is actually wired here?" — which
// capabilities exist, which packages provide them, what is missing and why.
// The agent and gateway read it instead of guessing.
//
//   node tools/compose.mjs --profile=full
//   node tools/compose.mjs --profile=voice
//   node tools/compose.mjs --list
//
// Composition never installs a provider silently and never substitutes one
// capability for another: a missing requirement is reported, not worked around.
// ---------------------------------------------------------------------------

import { readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join, resolve, relative } from "node:path";
import { checkRequirements } from "./requirements.mjs";
import { syncClaudeSkills } from "./claude-skills.mjs";
import { buildPlugin, producerSkillSources } from "./plugin.mjs";
import { isCapability, CAPABILITIES } from "@studio/contracts/src/vocabulary.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const CONFIG = JSON.parse(readFileSync(join(ROOT, "compose.config.json"), "utf-8"));

// ── Arguments ───────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const flag = (name) => args.some((a) => a === `--${name}`);
const value = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};

const quiet = flag("quiet");
const syncSkillsOnly = flag("sync-skills");
const log = (...m) => { if (!quiet) console.log(...m); };

if (flag("list")) {
  console.log("Profiles:\n");
  for (const [name, p] of Object.entries(CONFIG.profiles)) {
    console.log(`  ${name.padEnd(10)} ${p.summary}`);
    console.log(`  ${" ".repeat(10)} components: ${p.components.join(", ")}`);
    console.log(`  ${" ".repeat(10)} skills: ${p.skills.join(", ") || "(none)"}\n`);
  }
  process.exit(0);
}

// A previously composed profile wins over the default, so `bun install`'s
// postinstall does not silently reset a deliberate choice.
const previous = existsSync(join(ROOT, "composed.json"))
  ? JSON.parse(readFileSync(join(ROOT, "composed.json"), "utf-8"))
  : null;

const profileName = value("profile", previous?.profile ?? CONFIG.defaultProfile);
const profile = CONFIG.profiles[profileName];

if (!profile) {
  console.error(`Unknown profile "${profileName}". Known: ${Object.keys(CONFIG.profiles).join(", ")}`);
  process.exit(2);
}

// ── Requirement probes ──────────────────────────────────────────────────────

// ── Resolve the composition ─────────────────────────────────────────────────

const resolved = [];
const capabilities = {};
const problems = [];

for (const name of profile.components) {
  const component = CONFIG.components[name];
  if (!component) {
    problems.push(`profile "${profileName}" names unknown component "${name}"`);
    continue;
  }

  const present = existsSync(join(ROOT, component.path));
  if (!present) problems.push(`component "${name}" is missing from disk at ${component.path}`);

  const missing = checkRequirements(component);

  resolved.push({
    name,
    path: component.path,
    kind: component.kind,
    standalone: component.standalone,
    summary: component.summary,
    docs: component.docs,
    present,
    ready: present && missing.length === 0,
    missing,
  });

  for (const capability of component.capabilities) {
    // A capability is a contract with the runtime, which validates stage
    // requests against the canonical vocabulary. Composing a name that is not
    // in it produces a component that resolves and reports ready while no
    // stage can ever request it — which is exactly how graphics.animate sat
    // wired-but-unrequestable.
    if (!isCapability(capability)) {
      problems.push(
        `component "${name}" declares unknown capability "${capability}". ` +
          `Known: ${CAPABILITIES.join(", ")}`,
      );
      continue;
    }

    // A capability may legitimately have several providers — an image can come
    // from fal.ai per-image or from an OpenAI plan — so alternatives are
    // recorded rather than rejected. What the composer still refuses to do is
    // pick the winner (ADR-0015): if more than one component provides a
    // capability, the profile must name the default, below.
    const ready = present && missing.length === 0;
    if (capabilities[capability]) {
      capabilities[capability].providers.push({ name, ready });
    } else {
      capabilities[capability] = { provider: name, ready, providers: [{ name, ready }] };
    }
  }
}

// ── Default provider selection ──────────────────────────────────────────────
//
// Where a capability has alternatives, the profile says which one a stage gets
// when it asks for the capability without naming a provider. An unresolved
// choice is a composition problem: the alternative to failing here is picking
// silently, and "silently picked the metered provider" is a billing surprise.

const defaults = profile.defaultProviders ?? {};

for (const [capability, chosen] of Object.entries(defaults)) {
  const entry = capabilities[capability];
  if (!entry) {
    problems.push(
      `profile "${profileName}" names a default provider for "${capability}", which no composed component provides`,
    );
    continue;
  }
  if (!entry.providers.some((p) => p.name === chosen)) {
    problems.push(
      `profile "${profileName}" defaults "${capability}" to "${chosen}", which is not among its providers: ` +
        entry.providers.map((p) => p.name).join(", "),
    );
    continue;
  }
  entry.provider = chosen;
  entry.ready = entry.providers.find((p) => p.name === chosen).ready;
}

for (const [capability, entry] of Object.entries(capabilities)) {
  if (entry.providers.length > 1 && !defaults[capability]) {
    problems.push(
      `capability "${capability}" is provided by ${entry.providers.map((p) => `"${p.name}"`).join(" and ")}; ` +
        `profile "${profileName}" must name one in "defaultProviders"`,
    );
  }
}

// ── Skill composition ───────────────────────────────────────────────────────
//
// Sergio's skills (every set the profile names but the developer's, and the
// agent's own) go into the plugin, below: plugin/skills is what Claude Code,
// Codex, Pi and pva_list_skills read. This repository is where Sergio is
// developed, so its own skill folders get the developer's sets only:
// .claude/skills for Claude Code, .agents/skills for Pi and Codex.

const developerSets = Object.entries(CONFIG.skillSets)
  .filter(([, set]) => set.audience === "developer")
  .map(([name]) => name);

for (const setName of [...profile.skills, ...developerSets]) {
  const set = CONFIG.skillSets[setName];
  if (!set) problems.push(`profile "${profileName}" names unknown skill set "${setName}"`);
  else if (!existsSync(join(ROOT, set.path))) problems.push(`skill set "${setName}" is missing from disk at ${set.path}`);
}

const developerSources = developerSets.map((name) => join(ROOT, CONFIG.skillSets[name].path));
const developerSkills = syncClaudeSkills(developerSources, join(ROOT, ".claude", "skills"));
syncClaudeSkills(developerSources, join(ROOT, ".agents", "skills"));

// Production skills used to be copied into .pi/skills here; nothing reads them now.
rmSync(join(ROOT, ".pi", "skills"), { recursive: true, force: true });

// Sergio as a plugin: the producer's skills, and a server and hooks that run
// this checkout from whatever studio folder the plugin is installed in.
const plugin = buildPlugin({ root: ROOT, skillSources: producerSkillSources(ROOT, CONFIG, profile.skills) });

// ── Write composed.json ─────────────────────────────────────────────────────

const composed = {
  $comment: "Generated by tools/compose.mjs. Do not edit by hand; run `npm run compose -- --profile=<name>`.",
  profile: profileName,
  summary: profile.summary,
  composedAt: new Date().toISOString(),
  components: resolved,
  capabilities,
  skills: plugin.skills,
  developerSkills,
  problems,
};

writeFileSync(join(ROOT, "composed.json"), JSON.stringify(composed, null, 2) + "\n");

// ── Report ──────────────────────────────────────────────────────────────────

if (syncSkillsOnly && quiet && problems.length === 0) {
  process.exit(0);
}

log(`\nProfile: ${profileName} — ${profile.summary}\n`);

for (const c of resolved) {
  const mark = c.ready ? "✓" : c.present ? "!" : "✗";
  const scope = c.standalone ? "reusable" : "studio";
  log(`  ${mark} ${c.name.padEnd(15)} ${scope.padEnd(9)} ${c.path}`);
  for (const m of c.missing) log(`      needs ${m.kind}: ${m.name}`);
}

log(`\nCapabilities:`);
for (const [cap, info] of Object.entries(capabilities)) {
  log(`  ${info.ready ? "✓" : "!"} ${cap.padEnd(20)} <- ${info.provider}`);
}
log(`\nSkills: ${developerSkills.length} for the developer in .claude/skills/ and .agents/skills/`);
log(`Plugin: ${plugin.skills.length} skills, server and hooks in plugin/ (run here: ${ROOT})`);

if (problems.length) {
  console.error(`\n✗ ${problems.length} composition problem(s):`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}

const notReady = resolved.filter((c) => !c.ready);
if (notReady.length) {
  log(
    `\n! ${notReady.length} component(s) present but not ready. They are wired but their` +
      `\n  capabilities will fail until the requirements above are met. Nothing was` +
      `\n  substituted; see docs/install.md.`,
  );
}

log(`\nWrote composed.json\n`);
