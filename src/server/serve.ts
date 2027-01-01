/**
 * Serves the built sites. Three ways to run it:
 *   no PORT          seven local ports on this computer (the default)
 *   PORT             one listener, choosing the site by host name (one server, seven domains)
 *   PORT + KEYSTONE_SITE   one site only (one hosting service per organisation)
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AMENDMENTS, CONTRACTS } from "../scenarios/contracts.js";
import { ORG_IDS } from "../scenarios/index.js";
import { StaffAuth } from "./auth.js";
import { readBody, send } from "./http.js";
import { modelConfig } from "./interpreter.js";
import { keystoneApi } from "./keystone-api.js";
import { isLoopback, readOrigins, SITE_IDS, type SiteId } from "./origins.js";
import { orgApi, type Organisation } from "./org-api.js";
import { scriptedCompletion } from "./scripted.js";
import { OrgStore } from "./store.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
};

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

export interface Options {
  dist?: string;
  data?: string;
  env?: Record<string, string | undefined>;
  log?: (line: string) => void;
}

export async function start(options: Options = {}): Promise<{ servers: Server[]; codes: Partial<Record<string, string>>; stop(): Promise<void> }> {
  const env = options.env ?? process.env;
  const log = options.log ?? (() => {});
  const dist = options.dist ?? join(ROOT, "dist");
  const data = options.data ?? env["KEYSTONE_DATA"] ?? join(ROOT, "data");
  const origins = readOrigins(env);
  const port = env["PORT"];
  const only = env["KEYSTONE_SITE"] as SiteId | undefined;
  if (only && !SITE_IDS.includes(only)) throw new Error(`KEYSTONE_SITE must be one of ${SITE_IDS.join(", ")}`);
  if (only && !port) throw new Error("KEYSTONE_SITE needs PORT");
  const behindProxy = Boolean(port);
  const ids: SiteId[] = only ? [only] : [...SITE_IDS];
  const codes: Partial<Record<string, string>> = {};

  function organisation(id: string): Organisation {
    const origin = new URL(origins[id]!);
    const variable = `KEYSTONE_STAFF_CODE_${id.toUpperCase()}`;
    let code = env[variable];
    if (!code) {
      // A published site must have a code its owner chose; a local demo can make one up.
      if (behindProxy && !isLoopback(origin.hostname)) throw new Error(`Set ${variable} for the public ${id} console`);
      code = randomBytes(12).toString("base64url");
      codes[id] = code;
    }
    return { store: new OrgStore(CONTRACTS[id]!, data, AMENDMENTS[id]), auth: new StaffAuth(id, code, origin.protocol === "https:") };
  }

  function handler(id: SiteId): Handler {
    const origin = origins[id]!;
    const folder = resolve(dist, id);
    const org = (ORG_IDS as readonly string[]).includes(id) ? organisation(id as string) : null;
    const model = org ? null : modelConfig(env);
    const own = org ? null : keystoneApi(origin, model, behindProxy);
    return async (req, res) => {
      // Only Keystone may frame an organisation's bridge. Nobody may frame a staff console,
      // so no page can trick a signed-in person into clicking Approve.
      let path: string;
      try {
        path = decodeURIComponent(new URL(req.url ?? "/", origin).pathname);
      } catch {
        return send(res, 400, { error: "bad address" });
      }
      const file = join(folder, path.endsWith("/") ? `${path}index.html` : path);
      const bridge = file === join(folder, "bridge", "action-bridge.html");
      const ancestors = bridge ? `'self' ${origins.keystone}` : org ? "'none'" : "'self'";
      res.setHeader("Content-Security-Policy", `frame-ancestors ${ancestors}`);
      res.setHeader("X-Content-Type-Options", "nosniff");
      if (origin.startsWith("https:")) res.setHeader("Strict-Transport-Security", "max-age=86400");
      if (path.startsWith("/api/")) return org ? orgApi(req, res, path, origin, org, behindProxy) : own?.api(req, res, path);
      if (!org && path === "/local-inference/chat/completions" && req.method === "POST") {
        return send(res, 200, scriptedCompletion(await readBody(req)), "text/event-stream");
      }
      if (own?.inference && path === "/model/chat/completions" && req.method === "POST") return own.inference(req, res);
      if (!file.startsWith(folder + sep)) return send(res, 404, { error: "not found" });
      const body = await readFile(file).catch(() => null);
      if (!body) return send(res, 404, { error: "not found" });
      // Only the files another agent site needs are readable across origins.
      if (/\/(agent-manifest\.json|links\.json|[a-z]+\.network\.json)$/.test(path)) res.setHeader("Access-Control-Allow-Origin", "*");
      // With a model configured the manifest names it as this site's own, site-paid router.
      if (model && path === "/agent-manifest.json") {
        const manifest = JSON.parse(body.toString()) as { llm_router: Record<string, unknown> };
        manifest.llm_router = { ...manifest.llm_router, base_url: `${origin}/model`, mock: false, publisher_funded: true };
        return send(res, 200, manifest);
      }
      send(res, 200, body, TYPES[extname(file)] ?? "application/octet-stream");
    };
  }

  const handlers = new Map<string, Handler>(ids.map((id) => [new URL(origins[id]!).host, handler(id)]));

  function listen(listenPort: number, address: string, choose: (host: string) => Handler | undefined): Promise<Server> {
    const server = createServer(async (req, res) => {
      try {
        if (req.url === "/healthz") return send(res, 200, { ok: true });
        // Refusing other host names also blocks DNS rebinding against a local server.
        const run = choose(req.headers.host ?? "");
        if (!run) return send(res, 421, { error: "this server does not serve that host name" });
        await run(req, res);
      } catch (error) {
        console.error(error);
        if (!res.headersSent) send(res, 500, { error: "server error" });
      }
    });
    return new Promise((done, fail) => {
      server.once("error", fail);
      server.listen(listenPort, address, () => done(server));
    });
  }

  const servers = port
    ? [await listen(Number(port), "0.0.0.0", (host) => handlers.get(host))]
    : await Promise.all(
        ids.map((id) => {
          const url = new URL(origins[id]!);
          if (!isLoopback(url.hostname)) throw new Error("Public origins need PORT (see README, Deploy)");
          return listen(Number(url.port), "127.0.0.1", (host) => (host === url.host ? handlers.get(host) : undefined));
        }),
      );

  for (const id of ids) log(`${id.padEnd(9)} ${origins[id]}/${codes[id as string] ? `   staff code: ${codes[id as string]}` : ""}`);
  const stop = async (): Promise<void> => {
    await Promise.all(servers.map((s) => new Promise((done) => (s.closeAllConnections(), s.close(done)))));
  };
  return { servers, codes, stop };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await start({ log: console.log });
}
