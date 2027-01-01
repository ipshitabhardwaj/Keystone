export function setActionWindowPrompt(
  prompt: (info: { url: string; origin: string; brand?: string; signal?: AbortSignal }) => Promise<Window>,
): void;
