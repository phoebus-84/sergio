/**
 * pi-video-agent — Sergio's executive producer
 *
 * This is the package entry point. It registers the foundation
 * extension with session lifecycle handlers and version reporting.
 * Child issues will register additional tools, commands, skills,
 * and TUI components.
 */

// First: what the files of the folder this process started in name is found as it starts.
import { shownAddress } from "@av/start-environment";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { resolveConfig, checkServiceHealth } from "../src/config.js";
import { machinesReport } from "../src/machines.js";
import type { Integration } from "@av/integration";
import { registerWorkspaceTools } from "../src/workspace-tools.js";
import { registerPipelineTools } from "../src/pipeline-tools.js";
import { registerCapabilityTools } from "../src/capability-tools.js";
import { registerChooseTools } from "../src/choose-tools.js";
import { libraryRootNow, noteToolNames, registerIntegrations } from "../src/integration-host.js";
import { INTEGRATIONS } from "../src/integrations.generated.js";
import { registerFlux3MaxTools } from "../src/flux3-max-tools.js";
import { registerAvatarTools } from "../src/avatar-tools.js";
import { registerBlenderTools } from "../src/blender-tools.js";
import { closeRentedOnShutdown } from "../src/rented.js";
import { journalingRuns, keepingPrompts } from "../src/generations.js";
import { stepPerCall } from "../src/run-context.js";
import { holdingUnitNames } from "../src/unit-params.js";
import { registerJobTools } from "../src/job-tools.js";
import { registerRentedRenderTools } from "../src/rented-render-tools.js";
import { registerArchiveTools } from "../src/archive-tools.js";
import { registerMapillaryTools } from "../src/mapillary-tools.js";
import { registerSourceTools } from "../src/source-tools.js";
import { registerResearchTools } from "../src/research-tools.js";
import { holdingStart } from "../src/start-door.js";
import { refusingReferences } from "../src/reference-door.js";
import { registerAudioTools } from "../src/audio-tools.js";
import { registerMusicTools } from "../src/music-tools.js";
import { registerComfyUiWorkflowTools } from "../src/comfyui-workflows.js";
import { registerLongExtendTools } from "../src/long-extend-tools.js";
import { registerFilmTools } from "../src/film-tools.js";
import { registerMeaningTools } from "../src/meaning-tools.js";
import { registerCharacterTools } from "../src/character-tools.js";
import { registerApproachTools } from "../src/approach-tools.js";
import { registerPlaceTools } from "../src/place-tools.js";
import { registerStyleTools } from "../src/style-tools.js";
import { registerModelTools } from "../src/model-tools.js";
import { registerModelProfileTools } from "../src/model-profile-tools.js";
import { registerRigTools } from "../src/rig-tools.js";
import { registerRigSheetTools } from "../src/rig-sheet-tools.js";
import { registerMotionTools } from "../src/motion-tools.js";
import { registerSectionTools } from "../src/section-tools.js";
import { registerKeptTools } from "../src/kept-tools.js";
import { registerRigShotTools } from "../src/rig-shot-tools.js";
import { registerReleaseTools } from "../src/release-tools.js";
import { registerStageShotTools } from "../src/stage-shot-tools.js";
import { registerFaceTools } from "../src/face-tools.js";
import { registerLocationTools } from "../src/location-tools.js";
import { registerSkillTools } from "../src/skill-tools.js";
import { ESTIMATE_COST_TOOL, noteDefinitions, registerCostTools } from "../src/cost-tools.js";
import { passedOver } from "../src/model-choice.js";
import { sayingPassedOver } from "../src/models-asked.js";
import { TOOL_ROLES } from "../src/tool-roles.js";
import { registerIssueTools } from "../src/issue-report.js";
import { registerProducerGuard } from "../src/producer-guard.js";
import { registerSlashCommands } from "../src/slash-commands.js";
import { registerTuiComponents } from "../src/tui-status.js";
import { registerRpcHardening } from "../src/rpc-hardening.js";

// ---------------------------------------------------------------------------
// Module metadata
// ---------------------------------------------------------------------------

const PACKAGE_NAME = "pi-video-agent";

/** Resolved from package.json at load time. */
let packageVersion = "0.1.0";

try {
  // During development this resolves the local package.json.
  // When installed as a Pi package the path is relative to the extension.
  const url = new URL("../package.json", import.meta.url);
  // In tests the URL may not resolve; fall back to the default.
  if (url.protocol === "file:") {
    // Use a static import compatible with jiti / Node resolution.
    // We read the file to avoid depending on JSON import assertions.
    const fs = await import("node:fs/promises");
    const raw = await fs.readFile(url, "utf-8");
    const pkg = JSON.parse(raw) as { version?: string };
    if (pkg.version) packageVersion = pkg.version;
  }
} catch {
  // Keep the default version.
}

// ---------------------------------------------------------------------------
// Typed contracts
// ---------------------------------------------------------------------------

/** Health-check response returned by the `pva_version` tool. */
export interface PvaVersionResult {
  package: string;
  version: string;
  extensions: string;
  skills: string;
  ok: boolean;
}

/** Diagnostics collected during extension load. */
export interface PvaDiagnostics {
  packageName: string;
  packageVersion: string;
  extensionsPath: string;
  skillsPath: string;
  errors: string[];
  warnings: string[];
}

// ---------------------------------------------------------------------------
// Diagnostics builder
// ---------------------------------------------------------------------------

function buildDiagnostics(): PvaDiagnostics {
  const diagnostics: PvaDiagnostics = {
    packageName: PACKAGE_NAME,
    packageVersion,
    extensionsPath: "",
    skillsPath: "",
    errors: [],
    warnings: [],
  };

  try {
    const extUrl = new URL(".", import.meta.url);
    diagnostics.extensionsPath = extUrl.pathname;
  } catch {
    diagnostics.errors.push("Cannot resolve extensions directory URL");
  }

  try {
    const skillsUrl = new URL("../skills/", import.meta.url);
    diagnostics.skillsPath = skillsUrl.pathname;
  } catch {
    diagnostics.errors.push("Cannot resolve skills directory URL");
  }

  return diagnostics;
}

// ---------------------------------------------------------------------------
// Extension factory
// ---------------------------------------------------------------------------

export default function (api: ExtensionAPI): void {
  // The tools written here register through this, which notes their names (ADR-0074).
  const handWritten = new Set<string>();
  // Every tool's definition, whoever wrote it: pva_estimate_cost checks a call's parameters against it.
  const definitions = new Map<string, { name: string; parameters?: unknown }>();
  // Each call of a tool is a run, whoever makes it: what it writes is one step in the history (ADR-0088).
  // And the names of its unit are held before the tool is asked (ADR-0097).
  // Then, its names being a unit's, no tool is given a picture kept as a reference only (ADR-0095):
  // the last around a tool is the first asked, so a name that leads out is refused before any file is looked for by it.
  // Within them all, one that asks a model says what its unit's files hold of it that is passed over (ADR-0096):
  // it reads those files, so only of a unit whose names were held, and for a call that was not refused.
  // Then the text it is given is kept as its asset's prompt, before it asks anyone (ADR-0105); and, outermost,
  // the agent's call leaves the line in the journal that a person's run does.
  const pi = sayingPassedOver(keepingPrompts(refusingReferences(holdingUnitNames(stepPerCall(journalingRuns(holdingStart(api), libraryRootNow), libraryRootNow), (name) => definitions.get(name), libraryRootNow)), libraryRootNow),
    { roles: () => TOOL_ROLES, passedOver: (params) => passedOver(libraryRootNow(), params), estimate: ESTIMATE_COST_TOOL });
  const every = noteDefinitions(pi, definitions);
  const studio = noteToolNames(every, handWritten);
  const diagnostics = buildDiagnostics();
  const bootErrors: string[] = [...diagnostics.errors];
  const bootWarnings: string[] = [...diagnostics.warnings];

  // --- Lifecycle: session_start ----------------------------------------

  pi.on("session_start", (_event, ctx) => {
    const status = bootErrors.length > 0 ? "degraded" : "ready";

    if (bootErrors.length > 0) {
      ctx.ui.notify(
        `${PACKAGE_NAME} ${packageVersion} started with ${bootErrors.length} error(s): ${bootErrors.join("; ")}`,
        "error",
      );
    } else if (bootWarnings.length > 0) {
      ctx.ui.notify(
        `${PACKAGE_NAME} ${packageVersion} started with ${bootWarnings.length} warning(s)`,
        "warning",
      );
    } else if (ctx.mode === "tui") {
      ctx.ui.notify(
        `${PACKAGE_NAME} ${packageVersion} — ${status}`,
        "info",
      );
    }

    ctx.ui.setStatus("pva", `pva ${packageVersion} (${status})`);

    // Say up front whether the studio can see what this session will produce.
    // The agent resolves its library root from the working directory unless
    // AVG_LIBRARY_ROOT says otherwise, so starting Pi one directory over sends
    // a whole episode somewhere the gateway does not serve — silently, because
    // from the agent's side nothing is wrong. Probed rather than awaited: a
    // slow or absent gateway must not delay the session.
    void (async () => {
      try {
        const config = await resolveConfig();
        const { health } = await checkServiceHealth(config);
        const visibility = health["library-visibility"];
        if (visibility && !visibility.available) {
          ctx.ui.notify(visibility.message, "warning");
        }
      } catch {
        // Advisory only. Never fail a session over a diagnostic.
      }
    })();
  });

  // --- Lifecycle: session_shutdown -------------------------------------

  pi.on("session_shutdown", async (event, ctx) => {
    ctx.ui.setStatus("pva", "");
    // The process ends (Pi quits; the MCP server closes, which gives no reason): every machine it rented is
    // stopped and its cost settled before it exits, or the lease left is said. A session switch keeps its runs.
    await closeRentedOnShutdown((event as { reason?: string } | undefined)?.reason, (line, level) => {
      ctx.ui.notify(`rented machines: ${line}`, level);
      // Pi's screen goes with the process: what is left running is also written where it stays
      if (level === "error" && ctx.hasUI) process.stderr.write(`[pva] rented machines: ${line}\n`);
    });
  });

  // --- Tool: pva_version -----------------------------------------------

  studio.registerTool({
    name: "pva_version",
    label: "PVA Version",
    description:
      "Report the package version, extension paths, skill paths, and load-time diagnostics for pi-video-agent.",
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, _signal, _onUpdate, _ctx) {
      const result: PvaVersionResult = {
        package: diagnostics.packageName,
        version: diagnostics.packageVersion,
        extensions: diagnostics.extensionsPath,
        skills: diagnostics.skillsPath,
        ok: bootErrors.length === 0,
      };

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
        details: { pvaVersion: result, diagnostics },
      };
    },
  });

  // --- Tool: pva_diagnostics -------------------------------------------

  studio.registerTool({
    name: "pva_diagnostics",
    label: "PVA Diagnostics",
    description:
      "Return detailed load-time diagnostics for pi-video-agent including any errors or warnings.",
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, _signal, _onUpdate, _ctx) {
      const merged = {
        ...diagnostics,
        errors: [...bootErrors],
        warnings: [...bootWarnings],
      };

      const hasIssues = merged.errors.length > 0 || merged.warnings.length > 0;

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(merged, null, 2),
          },
        ],
        details: { diagnostics: merged },
        isError: hasIssues
          ? (undefined as unknown as boolean)
          : undefined,
      };
    },
  });

  // --- Tool: pva_config ------------------------------------------------

  studio.registerTool({
    name: "pva_config",
    label: "PVA Configuration",
    description:
      "Resolve Sergio's configuration including library root, gateway URL, service endpoints, and the operator's machines (the library's machines file: each machine asked over SSH whether it answers, and where each role runs). Never logs secret values.",
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, signal, _onUpdate, _ctx) {
      const config = await resolveConfig();
      const machines = await machinesReport(config.libraryRoot, process.env, signal ? { signal } : {});

      // Strip secrets from output
      const safe = {
        libraryRoot: config.libraryRoot,
        gatewayUrl: shownAddress(config.gatewayUrl),
        gatewayToken: config.gatewayToken ? "***" : "<not set>",
        falKeyRef: config.falKeyRef ? "***" : "<not set>",
        ttsWorkerUrl: shownAddress(config.ttsWorkerUrl),
        graphicsRendererPath: config.graphicsRendererPath,
        ffmpegComposerPath: config.ffmpegComposerPath,
        resolved: config.resolved,
        diagnostics: config.diagnostics,
        machines,
      };

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(safe, null, 2),
          },
        ],
        details: { config: safe },
      };
    },
  });

  // --- Tool: pva_health -------------------------------------------------

  studio.registerTool({
    name: "pva_health",
    label: "PVA Health Check",
    description:
      "Check the health of all configured studio services (library, gateway, TTS worker), and list the providers' keys the gateway reads by name and whether each is set: set is not a claim that a provider takes the key.",
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, _signal, _onUpdate, _ctx) {
      const config = await resolveConfig();
      const clients = await checkServiceHealth(config);

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(clients, null, 2),
          },
        ],
        details: { health: clients },
        isError: !clients.healthy ? true as unknown as boolean : undefined,
      };
    },
  });

  // --- Register workspace tools ----------------------------------------

  registerWorkspaceTools(studio);

  // --- Register pipeline tools ------------------------------------------

  registerPipelineTools(studio);

  // --- Register capability tools ----------------------------------------

  registerCapabilityTools(studio);
  registerChooseTools(studio);
  registerFlux3MaxTools(studio);
  registerAvatarTools(studio);
  registerBlenderTools(studio);
  registerJobTools(studio);
  registerSectionTools(studio);
  registerRentedRenderTools(studio);
  registerArchiveTools(studio);
  registerMapillaryTools(studio);
  registerSourceTools(studio);
  registerResearchTools(studio);
  registerAudioTools(studio);
  registerMusicTools(studio);
  registerComfyUiWorkflowTools(studio);
  registerLongExtendTools(studio);

  // --- Register film tools (ADR-0050) -----------------------------------

  registerFilmTools(studio);
  registerMeaningTools(studio);
  registerCharacterTools(studio);
  registerApproachTools(studio);
  registerPlaceTools(studio);
  registerStyleTools(studio);
  registerModelTools(studio);
  registerModelProfileTools(studio);
  registerRigTools(studio);
  registerRigSheetTools(studio);
  registerMotionTools(studio);
  registerKeptTools(studio);
  registerRigShotTools(studio);
  registerReleaseTools(studio);
  registerStageShotTools(studio);
  registerFaceTools(studio);
  registerLocationTools(studio);

  // --- Register skill and context tools ---------------------------------

  registerSkillTools(studio);

  // --- What a call would cost, asked before it is made (ADR-0086) -------

  registerCostTools(studio, definitions, INTEGRATIONS as readonly Integration[]);

  // --- When Sergio itself fails: a GitHub issue for the operator to post ---

  registerIssueTools(studio);

  // --- Under Pi: the producer's brief, and Sergio's code out of reach ---

  registerProducerGuard(studio);

  // --- Register slash commands ------------------------------------------

  registerSlashCommands(studio);

  // --- Register TUI components ------------------------------------------

  registerTuiComponents(studio);

  // --- Register RPC hardening -------------------------------------------

  registerRpcHardening(studio);

  // --- Every folder under integrations/ (ADR-0074), from a generated list ---
  // Last, so that a name a tool here already has is refused rather than taken.

  registerIntegrations(every, INTEGRATIONS, { taken: handWritten });
}
