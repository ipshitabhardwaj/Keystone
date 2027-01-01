/**
 * Every site's public address. A scheme, host and port together make an origin, and
 * each site needs its own. Set every KEYSTONE_ORIGIN_* variable to deploy elsewhere;
 * the same values must be present at build time and at run time.
 */
import { ORG_IDS, ORGANISATIONS } from "../scenarios/index.js";

export const SITE_IDS: readonly string[] = ["keystone", ...ORG_IDS];
export type SiteId = string;

const LOCAL: Record<SiteId, string> = {
  keystone: "http://127.0.0.1:4600",
  ...Object.fromEntries(ORGANISATIONS.map((o) => [o.id, `http://localhost:${o.port}`])),
};

export const isLoopback = (host: string): boolean => host === "localhost" || host === "127.0.0.1";

export function readOrigins(env: Record<string, string | undefined>): Record<SiteId, string> {
  const name = (id: SiteId): string => `KEYSTONE_ORIGIN_${id.toUpperCase()}`;
  const given = SITE_IDS.filter((id) => env[name(id)]);
  if (!given.length) return { ...LOCAL };
  if (given.length !== SITE_IDS.length) {
    throw new Error(`Set all seven origins or none. Missing: ${SITE_IDS.filter((id) => !env[name(id)]).map(name).join(", ")}`);
  }
  const origins = {} as Record<SiteId, string>;
  for (const id of SITE_IDS) {
    const url = new URL(env[name(id)] as string);
    if (url.pathname !== "/" || url.search || url.hash || url.username) throw new Error(`${name(id)} must be a bare origin such as https://example.org`);
    if (url.protocol !== "https:" && !isLoopback(url.hostname)) throw new Error(`${name(id)} must use https`);
    origins[id] = url.origin;
  }
  if (new Set(Object.values(origins)).size !== SITE_IDS.length) throw new Error("Each site needs a different origin");
  return origins;
}

export const ORIGINS = readOrigins(process.env);
