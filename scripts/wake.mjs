// Wake sleeping hosted services before a demo, using the KEYSTONE_ORIGIN_* addresses.
import { readOrigins } from "../build/server/origins.js";

const results = await Promise.all(
  Object.entries(readOrigins(process.env)).map(async ([site, origin]) => {
    for (let attempt = 0; attempt < 18; attempt++) {
      try {
        const response = await fetch(`${origin}/healthz`, { signal: AbortSignal.timeout(10_000) });
        if (response.ok && (await response.json()).ok) return `${site}: awake  ${origin}`;
      } catch {
        // still waking
      }
      await new Promise((done) => setTimeout(done, 5_000));
    }
    process.exitCode = 1;
    return `${site}: NOT answering  ${origin}`;
  }),
);
console.log(results.join("\n"));
