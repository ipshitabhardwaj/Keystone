/** Shared by the page and its site actions: the page supplies the deterministic answers. */
export const session: { plan: () => Record<string, unknown>; evaluate: () => Record<string, unknown> } = {
  plan: () => ({ instruction: "READ_NEXT=" }),
  evaluate: () => ({ status: "unknown", unknown: ["Nothing has been read yet"] }),
};
