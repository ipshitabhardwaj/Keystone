/** Keystone's grounded capabilities: its agents can ask the planner and run the solver, and change neither. */
import { session } from "./app/session.js";

interface Registry {
  register(definition: Record<string, unknown>): void;
}

const none = { type: "object", properties: {}, additionalProperties: false };

export function registerActions(actions: Registry): void {
  actions.register({
    name: "plan_discovery",
    description: "Work out, from the goal and the rules read so far, which organisations still have to be read. Read-only.",
    effect: "read",
    availability: "local-only",
    inputSchema: none,
    execute: async () => session.plan(),
  });
  actions.register({
    name: "evaluate_goal",
    description: "Run the deterministic solver on the visitor's selected goal and the rules read so far. Read-only.",
    effect: "read",
    availability: "local-only",
    inputSchema: none,
    execute: async () => session.evaluate(),
  });
}
