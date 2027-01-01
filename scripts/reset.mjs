// Forget every organisation's requests and decisions (stop the server first, or use a console's Reset).
import { rm } from "node:fs/promises";
await rm(new URL("../data", import.meta.url), { recursive: true, force: true });
console.log("Demo data cleared.");
