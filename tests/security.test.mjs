import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { StaffAuth } from "../build/server/auth.js";
import { readOrigins } from "../build/server/origins.js";
import { start } from "../build/server/serve.js";

const SITES = ["keystone", "health", "landlord", "insurer", "market", "council", "commissary"];
const O = Object.fromEntries(SITES.map((id, i) => [id, i ? `http://localhost:${4600 + i}` : "http://127.0.0.1:4600"]));
const env = { KEYSTONE_STAFF_CODE_LANDLORD: "landlord-test-code-1", KEYSTONE_STAFF_CODE_MARKET: "market-test-code-1" };

// node:http, so that the Origin, Cookie and Host headers are exactly what each test says.
function call(site, path, { method = "GET", body, raw, origin, host, cookie } = {}) {
  const url = new URL(O[site]);
  const headers = { Host: host ?? url.host };
  if (origin) headers.Origin = origin;
  if (cookie) headers.Cookie = cookie;
  const text = raw ?? (body === undefined ? undefined : JSON.stringify(body));
  if (text !== undefined) headers["Content-Type"] = "application/json";
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: url.port, path, method, headers }, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text: data, json: () => JSON.parse(data) }));
    });
    req.on("error", reject);
    req.end(text);
  });
}
const post = (site, path, body, extra = {}) => call(site, path, { method: "POST", body, origin: O[site], ...extra });
const login = async (site, code = env[`KEYSTONE_STAFF_CODE_${site.toUpperCase()}`]) => (await post(site, "/api/login", { code })).headers["set-cookie"]?.[0].split(";")[0];

let data;
let server;
before(async () => {
  data = await mkdtemp(join(tmpdir(), "keystone-"));
  server = await start({ data, env });
});
after(async () => {
  await server.stop();
  await rm(data, { recursive: true, force: true });
});

const ask = async (permitId = "landlord.issue-noc") => (await post("landlord", "/api/requests", { permitId, summary: "please" })).json();

test("manifests are public across origins; records and contracts are not", async () => {
  assert.equal((await call("landlord", "/agent-manifest.json")).headers["access-control-allow-origin"], "*");
  assert.equal((await call("landlord", "/api/contract")).headers["access-control-allow-origin"], undefined);
});

test("only the bridge may be framed, and only by Keystone", async () => {
  const frame = async (site, path) => (await call(site, path)).headers["content-security-policy"];
  assert.equal(await frame("landlord", "/"), "frame-ancestors 'none'");
  assert.equal(await frame("landlord", "/index.html"), "frame-ancestors 'none'");
  assert.equal(await frame("landlord", "/bridge/action-bridge.html"), `frame-ancestors 'self' ${O.keystone}`);
});

test("without a staff session nothing can be listed, decided or reset", async () => {
  const { requestId } = await ask();
  assert.equal((await call("landlord", "/api/requests")).status, 401);
  const decide = `/api/requests/${requestId}/decision`;
  assert.equal((await post("landlord", decide, { decision: "approved" })).status, 401);
  assert.equal((await post("landlord", decide, { decision: "approved" }, { cookie: "ks_staff_landlord=guess" })).status, 401);
  assert.equal((await post("landlord", "/api/reset", {})).status, 401);
  assert.equal((await call("landlord", "/api/contract")).json().permits[0].status, "pending");
});

test("wrong codes are refused and then throttled; the cookie is locked down", async () => {
  const good = await post("landlord", "/api/login", { code: env.KEYSTONE_STAFF_CODE_LANDLORD });
  assert.match(good.headers["set-cookie"][0], /HttpOnly; SameSite=Strict/);
  assert.equal((await post("market", "/api/login", { code: env.KEYSTONE_STAFF_CODE_LANDLORD })).status, 401);
  const statuses = [];
  for (let i = 0; i < 6; i++) statuses.push((await post("market", "/api/login", { code: "nope" })).status);
  assert.deepEqual(statuses, [401, 401, 401, 401, 429, 429]);
  assert.equal((await post("landlord", "/api/login", { code: env.KEYSTONE_STAFF_CODE_LANDLORD }, { origin: O.keystone })).status, 403);
});

test("a session works only at its own organisation, from its own pages", async () => {
  const cookie = await login("landlord");
  const { requestId } = await ask();
  const decide = `/api/requests/${requestId}/decision`;
  assert.equal((await post("landlord", decide, { decision: "approved" }, { cookie, origin: O.keystone })).status, 403);
  assert.equal((await post("landlord", decide, { decision: "approved" }, { cookie, origin: undefined })).status, 403);
  const relabelled = cookie.replace("landlord=", "market=");
  assert.equal((await post("market", "/api/reset", {}, { cookie: relabelled })).status, 401);
  assert.equal((await post("landlord", "/api/logout", {}, { cookie })).status, 200);
  assert.equal((await post("landlord", decide, { decision: "approved" }, { cookie })).status, 401);
});

test("request ids, ownership and state are validated", async () => {
  const cookie = await login("landlord");
  const { requestId } = await ask();
  assert.equal((await ask()).requestId, requestId);
  const bad = async (body, path = `/api/requests/${requestId}/decision`, site = "landlord") => (await post(site, path, body, { cookie })).status;
  assert.equal(await bad({ decision: "granted" }), 400);
  assert.equal(await bad({ decision: "approved", permitId: "landlord.allow-pickup" }), 400);
  assert.equal(await bad({ decision: "approved" }, "/api/requests/00000000-0000-0000-0000-000000000000/decision"), 404);
  assert.equal(await bad({ decision: "approved" }, "/api/requests/..%2f..%2f/decision"), 404);
  assert.equal((await post("landlord", "/api/requests", { permitId: "market.trial-stall", summary: "x" })).status, 400);
  assert.equal((await post("landlord", "/api/requests", { permitId: "landlord.issue-noc", summary: "x", status: "approved" })).status, 400);
  assert.equal((await call("landlord", "/api/requests", { method: "POST", raw: "{oops", origin: O.landlord })).status, 400);
  assert.equal(await bad({ decision: "approved" }), 200);
  assert.equal(await bad({ decision: "rejected" }), 409);
});

test("an approval survives a restart, the session does not", async () => {
  const cookie = await login("landlord");
  await server.stop();
  server = await start({ data, env });
  assert.equal((await call("landlord", "/api/contract")).json().permits[0].status, "approved");
  assert.equal((await call("landlord", "/api/requests", { cookie })).status, 401);
});

test("a tampered record is an error, not a decision", async () => {
  await writeFile(join(data, "market.json"), JSON.stringify([{ id: "x", organisation: "landlord", permitId: "market.trial-stall", status: "approved" }]));
  const original = console.error;
  console.error = () => {};
  try {
    assert.equal((await call("market", "/api/contract")).status, 500);
  } finally {
    console.error = original;
    await rm(join(data, "market.json"));
  }
});

const permit = async (site, id) => (await call(site, "/api/contract")).json().permits.find((p) => p.id === id);
const policy = async (site, amended, offline, extra = {}) => post(site, "/api/policy", { amended, offline }, { cookie: await login(site), ...extra });

test("only the owner can change its policy, and only from its own pages", async () => {
  const cookie = await login("landlord");
  assert.equal((await post("landlord", "/api/policy", { amended: true, offline: false })).status, 401);
  assert.equal((await post("landlord", "/api/policy", { amended: true, offline: false }, { cookie, origin: O.keystone })).status, 403);
  assert.equal((await post("market", "/api/policy", { amended: false, offline: true }, { cookie: cookie.replace("landlord=", "market=") })).status, 401);
  assert.equal((await post("landlord", "/api/policy", { amended: "yes", offline: false }, { cookie })).status, 400);
  assert.equal((await post("landlord", "/api/policy", { amended: true, offline: false, rules: [] }, { cookie })).status, 400);
  assert.equal((await post("market", "/api/policy", { amended: true, offline: false }, { cookie: await login("market") })).status, 400);
  assert.equal((await call("landlord", "/api/policy")).status, 401);
});

test("changed terms make an approval out of date, and an old request can no longer be approved", async () => {
  const cookie = await login("landlord");
  await post("landlord", "/api/reset", {}, { cookie });
  const approve = (id) => post("landlord", `/api/requests/${id}/decision`, { decision: "approved" }, { cookie });
  const first = (await ask()).requestId;
  assert.equal((await approve(first)).status, 200);
  const before = (await call("landlord", "/api/contract")).json().revision;

  await post("landlord", "/api/policy", { amended: true, offline: false }, { cookie });
  assert.equal((await permit("landlord", "landlord.issue-noc")).status, "stale");
  const amended = (await call("landlord", "/api/contract")).json();
  assert.ok(amended.amendment && amended.revision > before);

  const second = (await ask()).requestId;
  assert.notEqual(second, first);
  await post("landlord", "/api/policy", { amended: false, offline: false }, { cookie });
  assert.equal((await approve(second)).status, 409, "made against the amended terms, which no longer apply");
});

test("an offline organisation publishes nothing and accepts nothing, but staff can bring it back", async () => {
  assert.equal((await policy("market", false, true)).status, 200);
  assert.equal((await call("market", "/api/contract")).status, 503);
  assert.equal((await post("market", "/api/requests", { permitId: "market.trial-stall", summary: "x" })).status, 503);
  assert.equal((await call("landlord", "/api/contract")).status, 200);
  assert.equal((await policy("market", false, false)).status, 200);
  assert.equal((await call("market", "/api/contract")).status, 200);
});

test("a malformed address is refused without a server error", async () => {
  assert.equal((await call("keystone", "/%E0%A4%A")).status, 400);
});

test("a foreign Host name and path escapes are refused", async () => {
  assert.equal((await call("keystone", "/", { host: "evil.example" })).status, 421);
  assert.equal((await call("keystone", "/..%2f..%2fpackage.json")).status, 404);
});

test("secure cookies and short codes", () => {
  const auth = new StaffAuth("landlord", "a-long-enough-code", true);
  assert.match(auth.login("a-long-enough-code", "c").cookie, /^__Host-ks_staff_landlord=.*; Secure$/);
  assert.throws(() => new StaffAuth("landlord", "short", true), /at least 12/);
  let time = 0;
  const timed = new StaffAuth("market", "a-long-enough-code", false, () => time);
  const cookie = timed.login("a-long-enough-code", "c").cookie.split(";")[0];
  assert.equal(timed.signedIn(cookie), true);
  time += 3 * 60 * 60 * 1000;
  assert.equal(timed.signedIn(cookie), false);
});

test("deployment settings fail loudly when wrong", async () => {
  const all = (patch = {}) => ({ ...Object.fromEntries(SITES.map((id) => [`KEYSTONE_ORIGIN_${id.toUpperCase()}`, `https://${id}.example`])), ...patch });
  assert.equal(readOrigins(all()).market, "https://market.example");
  assert.throws(() => readOrigins({ KEYSTONE_ORIGIN_MARKET: "https://m.example" }), /all seven/);
  assert.throws(() => readOrigins(all({ KEYSTONE_ORIGIN_MARKET: "http://m.example" })), /https/);
  assert.throws(() => readOrigins(all({ KEYSTONE_ORIGIN_MARKET: "https://health.example" })), /different/);
  assert.throws(() => readOrigins(all({ KEYSTONE_ORIGIN_MARKET: "https://m.example/path" })), /bare origin/);
  await assert.rejects(start({ data, env: all({ PORT: "0" }) }), /KEYSTONE_STAFF_CODE_HEALTH/);
});

test("an approval stops counting when the rule it sets aside can no longer be waived", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { OrgStore } = await import("../build/server/store.js");
  const { CONTRACTS } = await import("../build/scenarios/contracts.js");
  const contract = Object.values(CONTRACTS).find((c) => c.permits.some((p) => p.effect.kind === "waive"));
  const permit = contract.permits.find((p) => p.effect.kind === "waive");
  const folder = await mkdtemp(join(tmpdir(), "keystone-terms-"));
  const store = new OrgStore(contract, folder, { title: "No more exceptions", apply: (c) => (c.rules.find((r) => r.id === permit.effect.ruleId).waivable = false) });
  const made = store.create(permit.id, "Please.");
  store.decide(made.value.id, "approved");
  assert.equal(store.published().permits.find((p) => p.id === permit.id).status, "approved");
  store.setPolicy(true, false);
  const after = store.published();
  assert.equal(after.permits.find((p) => p.id === permit.id).status, "stale");
  assert.notEqual(after.rules.find((r) => r.id === permit.effect.ruleId).status, "waived");
  await rm(folder, { recursive: true, force: true });
});
