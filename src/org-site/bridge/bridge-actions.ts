/**
 * The only two things this organisation shares with other sites. The bridge loads this
 * module in a frame (reads) or window (writes) on the organisation's own origin.
 * There is deliberately no action that approves anything.
 */
import { CALLERS, ORG_ID, PERMIT_IDS } from "../config.js";

interface Registry {
  register(definition: Record<string, unknown>): void;
}

const api = (path: string): string => new URL(`../api/${path}`, import.meta.url).href;

async function json(response: Response): Promise<unknown> {
  if (!response.ok) throw new Error(`${ORG_ID} answered HTTP ${response.status}`);
  return response.json();
}

export function registerActions(actions: Registry): void {
  actions.register({
    name: "get_rules",
    description: "Read this organisation's published rules and the permits it can issue, with their current status.",
    effect: "read",
    availability: "bridge",
    callerOrigins: CALLERS,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => json(await fetch(api("contract"), { cache: "no-store" })),
  });
  if (!PERMIT_IDS.length) return;
  actions.register({
    name: "request_exception",
    description: "Ask this organisation for a permit. Its staff decide later; this call never grants anything.",
    effect: "write",
    availability: "bridge",
    callerOrigins: CALLERS,
    inputSchema: {
      type: "object",
      properties: {
        permitId: { type: "string", enum: PERMIT_IDS },
        summary: { type: "string", maxLength: 300 },
      },
      required: ["permitId", "summary"],
      additionalProperties: false,
    },
    execute: async (args: { permitId: string; summary: string }) =>
      json(await fetch(api("requests"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(args) })),
  });
}
