// ---------------------------------------------------------------------------
// Which kind of work each tool asks a model for (ADR-0092)
// ---------------------------------------------------------------------------
// Each tool that asks a model says so beside itself (`ToolRoles`: when it
// does, and the role's id), and an integration's tool in its description
// (`modelRoles`). Here they are gathered under the tools' names. Nothing is
// chosen by them yet: every tool picks its model as it did. The roles are the
// contracts' (model-roles.json); tests/model-roles.test.ts holds each to one
// there is, and the model a tool uses to the role it asks for.
// ---------------------------------------------------------------------------

import type { Integration } from "@av/integration";
import { MODEL_ROLES } from "@studio/contracts/src/model-roles.mjs";
import type { ModelRole } from "@studio/contracts/src/model-profile.mjs";
import { CLEAN_VOICE_ROLES } from "./audio-tools.js";
import { AVATAR_ROLES } from "./avatar-tools.js";
import { ALIGN_ROLES, H3_ROLES, SPEECH_ROLES } from "./capability-tools.js";
import { COMFYUI_RUN_ROLES } from "./comfyui-workflows.js";
import { FLUX3_MAX_ROLES } from "./flux3-max-tools.js";
import { IMAGE_ROLES } from "./image-request.js";
import { INTEGRATIONS } from "./integrations.generated.js";
import { LOCATION_ROLES } from "./location-tools.js";
import { MODEL_TOOL_ROLES } from "./model-tools.js";
import { MOTION_ROLES } from "./motion-tools.js";
import { RIG_ROLES } from "./rig-tools.js";

/** When a tool asks a model, and for which kind of work, by its id. */
export type ToolRoles = Readonly<Record<string, string>>;

/** Every tool that asks a model for work, whoever wrote it. */
export const TOOL_ROLES: Readonly<Record<string, ToolRoles>> = {
  pva_generate_image: IMAGE_ROLES,
  pva_generate_images: IMAGE_ROLES,
  pva_generate_minimax_h3_video: H3_ROLES,
  pva_generate_flux3_max_video: FLUX3_MAX_ROLES,
  pva_generate_avatar_speech: AVATAR_ROLES,
  pva_synthesize_speech: SPEECH_ROLES,
  pva_align_take: ALIGN_ROLES,
  pva_clean_voice: CLEAN_VOICE_ROLES,
  pva_generate_model: MODEL_TOOL_ROLES,
  pva_rig_model: RIG_ROLES,
  pva_generate_motion: MOTION_ROLES,
  ...LOCATION_ROLES,
  pva_comfyui_run: COMFYUI_RUN_ROLES,
  ...Object.fromEntries((INTEGRATIONS as readonly Integration[]).flatMap((integration) => integration.tools).flatMap((tool) => (tool.modelRoles ? [[tool.name, tool.modelRoles]] : []))),
};

/** Every role, with the tools that ask for it. */
export const rolesAsked = (): ModelRole[] => MODEL_ROLES.map((role) => ({
  ...structuredClone(role) as ModelRole,
  askedBy: Object.entries(TOOL_ROLES).flatMap(([tool, asks]) => Object.entries(asks).filter(([, id]) => id === role.id).map(([when]) => ({ tool, when }))),
}));
