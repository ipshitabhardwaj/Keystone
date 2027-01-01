/** One organisation's API. Published rules are open; records and decisions are for staff. */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { StaffAuth } from "./auth.js";
import { clientOf, ownJson, send } from "./http.js";
import type { OrgStore } from "./store.js";

export interface Organisation {
  store: OrgStore;
  auth: StaffAuth;
}

export async function orgApi(req: IncomingMessage, res: ServerResponse, path: string, origin: string, org: Organisation, behindProxy: boolean): Promise<void> {
  // No CORS header is ever sent here, so other origins cannot read these answers.
  const { store, auth } = org;
  const cookie = req.headers.cookie;
  if (req.method === "GET") {
    if (path === "/api/contract") {
      return store.policy().offline ? send(res, 503, { error: "this organisation's service is offline" }) : send(res, 200, store.published());
    }
    if (path === "/api/policy") {
      if (!auth.signedIn(cookie)) return send(res, 401, { error: "staff sign-in required" });
      return send(res, 200, { ...store.policy(), amendment: store.amendment?.title ?? null });
    }
    if (path === "/api/session") return send(res, 200, { signedIn: auth.signedIn(cookie) });
    if (path === "/api/requests") return auth.signedIn(cookie) ? send(res, 200, store.requests()) : send(res, 401, { error: "staff sign-in required" });
    return send(res, 404, { error: "not found" });
  }
  if (req.method !== "POST") return send(res, 405, { error: "method not allowed" });

  const decision = /^\/api\/requests\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/decision$/.exec(path);
  const fields = path === "/api/login" ? ["code"] : path === "/api/policy" ? ["amended", "offline"] : path === "/api/requests" ? ["permitId", "summary"] : decision ? ["decision"] : [];
  const known = decision || ["/api/login", "/api/logout", "/api/reset", "/api/requests", "/api/policy"].includes(path);
  if (!known) return send(res, 404, { error: "not found" });
  const body = await ownJson(req, res, origin, fields);
  if (!body) return;

  if (path === "/api/login") {
    const result = auth.login(body["code"], clientOf(req, behindProxy));
    if (result === "throttled") return send(res, 429, { error: "too many wrong codes; wait a minute" });
    if (result === "wrong") return send(res, 401, { error: "wrong access code" });
    res.setHeader("Set-Cookie", result.cookie);
    return send(res, 200, { signedIn: true });
  }
  if (path === "/api/logout") {
    res.setHeader("Set-Cookie", auth.logout(cookie));
    return send(res, 200, { signedIn: false });
  }
  // A resident's request is anonymous. It can only ever create a pending record.
  if (path === "/api/requests") {
    if (store.policy().offline) return send(res, 503, { error: "this organisation's service is offline" });
    const made = store.create(body["permitId"], body["summary"]);
    return made.ok ? send(res, 200, { ok: true, requestId: made.value.id, status: made.value.status }) : send(res, made.status, { error: made.error });
  }
  if (!auth.signedIn(cookie)) return send(res, 401, { error: "staff sign-in required" });
  if (path === "/api/reset") {
    store.reset();
    return send(res, 200, { ok: true });
  }
  if (path === "/api/policy") {
    const set = store.setPolicy(body["amended"], body["offline"]);
    return set.ok ? send(res, 200, set.value) : send(res, set.status, { error: set.error });
  }
  const made = store.decide((decision as RegExpExecArray)[1] as string, body["decision"]);
  return made.ok ? send(res, 200, made.value) : send(res, made.status, { error: made.error });
}
