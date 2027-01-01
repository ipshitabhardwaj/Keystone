/** The scenarios Keystone ships with. Adding one means adding its folder and listing it here. */
import { ALDER_VALE } from "./alder-vale/scenario.js";
import type { OrganisationEntry, Scenario } from "./types.js";

export type { OrganisationEntry, Scenario };

export const SCENARIOS: readonly Scenario[] = [ALDER_VALE];
/** Every organisation whose site this build serves. Ids are unique across scenarios. */
export const ORGANISATIONS: readonly OrganisationEntry[] = SCENARIOS.flatMap((s) => s.organisations);
export const ORG_IDS: readonly string[] = ORGANISATIONS.map((o) => o.id);
export const findScenario = (id: unknown): Scenario | undefined => SCENARIOS.find((s) => s.id === id);
export const scenarioOf = (orgId: string): Scenario | undefined => SCENARIOS.find((s) => s.organisations.some((o) => o.id === orgId));
