/** The organisation's own page offers its agent the same read, on this origin only. */
interface Registry {
  register(definition: Record<string, unknown>): void;
}

export function registerActions(actions: Registry): void {
  actions.register({
    name: "get_rules",
    description: "Read this organisation's published rules and permits.",
    effect: "read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    execute: async () => (await fetch(new URL("api/contract", import.meta.url), { cache: "no-store" })).json(),
  });
}
