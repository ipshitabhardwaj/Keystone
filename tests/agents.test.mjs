/* The site-paid model router and the scripted stand-in. No real model is used here. */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { scriptedCompletion } from "../build/server/scripted.js";
import { start } from "../build/server/serve.js";

const KEYSTONE = "http://127.0.0.1:4600";
const SECRET = "test-model-key-never-shown";

function call(path, { method = "GET", body, origin } = {}) {
  const headers = { ...(origin ? { Origin: origin } : {}), ...(body ? { "Content-Type": "application/json" } : {}) };
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: 4600, path, method, headers }, (res) => {
      let text = "";
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text, json: () => JSON.parse(text) }));
    });
    req.on("error", reject);
    req.end(body && JSON.stringify(body));
  });
}

let provider;
let server;
let data;
let seen = [];
let status = 200;
before(async () => {
  provider = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
      res.writeHead(status, { "Content-Type": "text/event-stream" });
      res.end(status === 200 ? "data: [DONE]\n\n" : `provider error mentioning ${SECRET}`);
    });
  });
  await new Promise((done) => provider.listen(0, "127.0.0.1", done));
  data = await mkdtemp(join(tmpdir(), "keystone-agents-"));
  server = await start({ data, env: { KEYSTONE_LLM_API_KEY: SECRET, KEYSTONE_LLM_MODEL: "test-model", KEYSTONE_LLM_BASE_URL: `http://127.0.0.1:${provider.address().port}/v1` } });
});
after(async () => {
  await server.stop();
  provider.close();
  await rm(data, { recursive: true, force: true });
});

const turn = (body, origin = KEYSTONE) => call("/model/chat/completions", { method: "POST", body, origin });
const messages = [{ role: "user", content: "Investigate." }];
const tool = (name) => ({ type: "function", function: { name, parameters: {} } });

test("with a model configured, the manifest names this site's own router and carries no key", async () => {
  const router = (await call("/agent-manifest.json")).json().llm_router;
  assert.deepEqual([router.base_url, router.mock, router.publisher_funded], [`${KEYSTONE}/model`, false, true]);
  assert.equal((await call("/agent-manifest.json")).text.includes(SECRET), false);
  assert.deepEqual((await call("/api/config")).json(), { model: "test-model" });
});

test("the key and the model settings are added here, not taken from the page", async () => {
  const reply = await turn({ model: "something-expensive", max_tokens: 999999, temperature: 2, messages, tools: [tool("website_plan_discovery"), tool("landlord")] });
  assert.equal(reply.status, 200);
  assert.match(reply.headers["content-type"], /event-stream/);
  const sent = seen.at(-1);
  assert.equal(sent.url, "/v1/chat/completions");
  assert.equal(sent.auth, `Bearer ${SECRET}`);
  assert.deepEqual([sent.body.model, sent.body.max_tokens, sent.body.temperature, sent.body.stream], ["test-model", 2000, 0, true]);
});

test("other origins and other people's agents are refused before the provider is called", async () => {
  const before = seen.length;
  assert.equal((await turn({ messages }, "https://elsewhere.example")).status, 403);
  assert.equal((await turn({ messages }, null)).status, 403);
  assert.equal((await turn({ messages, tools: [tool("send_email")] })).status, 400);
  assert.equal((await turn({ messages: [] })).status, 400);
  assert.equal((await turn({ messages: Array(61).fill(messages[0]) })).status, 400);
  assert.equal((await turn({ messages: [{ role: "user", content: "x".repeat(130_000) }] })).status, 400);
  assert.equal(seen.length, before);
});

test("a provider failure is reported without its reply or the key", async () => {
  const original = console.error;
  const logged = [];
  console.error = (line) => logged.push(line);
  status = 401;
  try {
    const reply = await turn({ messages });
    assert.equal(reply.status, 502);
    assert.equal(reply.text.includes(SECRET), false);
    assert.equal(logged.join().includes(SECRET), false);
  } finally {
    status = 200;
    console.error = original;
  }
});

test("model use is limited per caller", async () => {
  const statuses = [];
  for (let i = 0; i < 65; i++) statuses.push((await turn({ messages })).status);
  assert.ok(statuses.includes(429) && statuses.indexOf(429) <= 60);
});

test("the scripted stand-in asks the planner, then only the organisations it named", () => {
  const tools = ["health", "landlord", "insurer", "website_plan_discovery", "goal_analyst"].map(tool);
  const next = (results) => {
    const out = scriptedCompletion(JSON.stringify({ messages: [...messages, ...results], tools }));
    const delta = JSON.parse(out.slice(6, out.indexOf("\n"))).choices[0].delta;
    return delta.tool_calls?.[0].function.name ?? delta.content;
  };
  const plan = { role: "tool", name: "website_plan_discovery", content: JSON.stringify({ result: "READ_NEXT=landlord,health" }) };
  assert.equal(next([]), "website_plan_discovery");
  assert.equal(next([plan]), "landlord");
  assert.equal(next([plan, { role: "tool", name: "landlord" }]), "health");
  assert.equal(next([plan, { role: "tool", name: "landlord" }, { role: "tool", name: "health" }]), "goal_analyst");
});
