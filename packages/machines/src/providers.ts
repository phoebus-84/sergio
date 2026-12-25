// The providers, by the name a provision block gives. The table is open: a
// new provider is one module that exports a ProviderDefinition (its fields as
// data, its Provisioner) and one `registerProvider` call; the machines file is
// checked against whatever is registered, so no tool changes for it.

import { MachineError } from "./errors.js";
import type { ProviderDefinition, Provision, Provisioner, ProvisionerDeps, Providers } from "./provision.js";
import { aws } from "./providers/aws.js";
import { runpod } from "./providers/runpod.js";

/** The providers this package ships. */
export const BUILT_IN_PROVIDERS: Providers = Object.freeze({ [runpod.name]: runpod, [aws.name]: aws });

const registry = new Map<string, ProviderDefinition>(Object.entries(BUILT_IN_PROVIDERS));

/** Refuses a provider that does not say where its credential goes. */
function saysWhere(definition: ProviderDefinition): void {
  const to = definition.credentialGoesTo as ProviderDefinition["credentialGoesTo"] | undefined;
  if (!to || !("program" in to ? to.program : to.hosts?.length)) throw new MachineError("unknown-provider", `${definition.name} does not say where its credential goes (credentialGoesTo)`);
}

/** Adds a provider for every later read of a machines file and every start; a name already taken is refused unless `replace`. */
export function registerProvider(definition: ProviderDefinition, options: { replace?: boolean } = {}): void {
  if (!/^[a-z][a-z0-9-]*$/.test(definition.name)) throw new MachineError("unknown-provider", `${definition.name}: a provider name is lower-case letters, digits and "-"`);
  if (registry.has(definition.name) && !options.replace) throw new MachineError("unknown-provider", `a provider called ${definition.name} is already registered`);
  saysWhere(definition);
  registry.set(definition.name, definition);
}

/** The providers registered now. */
export function registeredProviders(): Providers {
  return Object.freeze(Object.fromEntries(registry));
}

/** The provisioner for a block's provider. */
export function provisionerFor(spec: Provision, deps: ProvisionerDeps = {}, providers: Providers = registeredProviders()): Provisioner {
  const definition = providers[spec.provider];
  if (!definition) throw new MachineError("unknown-provider", `${spec.provider} is not a provider (${Object.keys(providers).join(", ")})`);
  saysWhere(definition);
  return definition.create(deps);
}
