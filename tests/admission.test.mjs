// Adversarial: the server alone decides what may be investigated, and refusing costs nothing.
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { start } from "../build/server/serve.js";

const KEYSTONE = "http://127.0.0.1:4600";

function call(path, { body, raw, origin = KEYSTONE, method = "POST", type = "application/json" } = {}) {
  const payload = raw ?? (body === undefined ? undefined : JSON.stringify(body));
  const headers = { ...(origin ? { Origin: origin } : {}), ...(payload === undefined ? {} : { "Content-Type": type }) };
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: 4600, path, method, headers }, (res) => {
      let text = "";
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode, json: JSON.parse(text) }));
    });
    req.on("error", reject);
    req.end(payload);
  });
}

let server;
let data;
let provider;
/** Every request any organisation's site, or the model, receives. */
const contacted = [];

before(async () => {
  provider = createServer((req, res) => {
    contacted.push("model");
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: "{}" } }] }));
  });
  await new Promise((done) => provider.listen(0, "127.0.0.1", done));
  data = await mkdtemp(join(tmpdir(), "keystone-admission-"));
  server = await start({ data, env: { KEYSTONE_LLM_API_KEY: "k", KEYSTONE_LLM_MODEL: "m", KEYSTONE_LLM_BASE_URL: `http://127.0.0.1:${provider.address().port}/v1` } });
  for (const site of server.servers) {
    site.on("request", (req) => {
      if (req.headers.host !== "127.0.0.1:4600") contacted.push(`${req.headers.host}${req.url}`);
    });
  }
});
after(async () => {
  await server.stop();
  provider.close();
  await rm(data, { recursive: true, force: true });
});

const sourdough = { text: "Sell my sourdough at a market stall", choices: [["sell.market_stall"], ["make.home_kitchen"]] };
const ask = (extra) => call("/api/investigation", { body: { scenario: "alder-vale", goal: { preset: "any" }, ...extra } });

/** Runs requests that must be turned away, then shows that nothing else happened. */
async function turnedAway(expected, requests) {
  const seen = contacted.length;
  const files = await readdir(data);
  for (const [name, send] of requests) {
    const reply = await send();
    assert.equal(reply.status, expected, `${name}: ${JSON.stringify(reply.json)}`);
    assert.equal(reply.json.goal, undefined, name);
    assert.ok(reply.json.error, name);
  }
  assert.equal(contacted.length, seen, `contacted: ${contacted.slice(seen).join(", ")}`);
  assert.deepEqual(await readdir(data), files);
}

test("an unsupported goal sent straight to the API is refused, whatever choices come with it", async () => {
  for (const text of ["Rent out a spare room", "Host a concert in a public park", "Learn to play the guitar", "I do not want to sell bread"]) {
    await turnedAway(422, [[text, () => ask({ goal: { ...sourdough, text }, acceptPartial: true })]]);
    const reply = await ask({ goal: { ...sourdough, text } });
    assert.equal(reply.json.outcome, "unsupported");
  }
});

test("a scenario must be a registered one", async () => {
  await turnedAway(400, ["concert-park", "ALDER-VALE", "__proto__", "constructor", "", null, 1, ["alder-vale"], { id: "alder-vale" }, undefined].map((scenario) => [
    String(scenario),
    () => call("/api/investigation", { body: { scenario, goal: { preset: "any" } } }),
  ]));
  await turnedAway(400, [["goal check", () => call("/api/goal", { body: { text: "Sell bread", scenario: "nowhere" } })]]);
  await turnedAway(400, [["rule reading", () => call("/api/interpret", { body: { text: "Stalls are banned", facts: [] } })]]);
});

test("a result the client claims is never read", async () => {
  const forged = [{ supported: true }, { outcome: "supported" }, { coverage: "supported" }, { cleared: true }];
  await turnedAway(400, forged.map((extra) => [JSON.stringify(extra), () => ask({ goal: { ...sourdough, text: "Rent out a spare room" }, ...extra })]));
  await turnedAway(400, forged.map((extra) => [`inside the goal ${JSON.stringify(extra)}`, () => ask({ goal: { ...sourdough, ...extra } })]));
  await turnedAway(400, [["on the goal check", () => call("/api/goal", { body: { text: "Rent out a spare room", supported: true } })]]);
});

test("missing or malformed goal information is refused", async () => {
  const goals = [
    undefined, null, "any", [], {}, { preset: "nope" }, { preset: "any", text: "Sell bread" }, { text: sourdough.text }, { choices: sourdough.choices },
    { ...sourdough, text: "" }, { ...sourdough, text: "bread ".repeat(100) }, { ...sourdough, choices: [] }, { ...sourdough, choices: [["sell.market_stall"]] },
    { ...sourdough, choices: [[], ["make.home_kitchen"]] }, { ...sourdough, choices: [["sell.by_drone"], ["make.home_kitchen"]] },
    { ...sourdough, choices: [["make.home_kitchen"], ["sell.market_stall"]] }, { ...sourdough, choices: [["sell.market_stall", "sell.market_stall"], ["make.home_kitchen"]] },
  ];
  await turnedAway(400, goals.map((goal) => [JSON.stringify(goal) ?? "no goal", () => call("/api/investigation", { body: { scenario: "alder-vale", goal } })]));
  const answers = [{ "has.food_certificate": true }, { "sell.market_stall": true }, { "you.rents_home": "yes" }, { "you.is_admin": true }, [], null, "yes"];
  await turnedAway(400, answers.map((value) => [JSON.stringify(value), () => ask({ answers: value })]));
  await turnedAway(400, [["acceptPartial", () => ask({ acceptPartial: "true" })], ["not JSON", () => call("/api/investigation", { raw: "{" })]]);
});

test("other sites and other content types cannot ask", async () => {
  const body = { scenario: "alder-vale", goal: { preset: "any" } };
  await turnedAway(403, [["another origin", () => call("/api/investigation", { body, origin: "http://localhost:4604" })], ["no origin", () => call("/api/investigation", { body, origin: "" })]]);
  await turnedAway(415, [["form post", () => call("/api/investigation", { body, type: "text/plain" })]]);
});

test("a partly covered goal starts only after the person has accepted that", async () => {
  const goal = { ...sourdough, text: "Sell cakes at a market" };
  await turnedAway(409, [["unconfirmed", () => ask({ goal })]]);
  const refused = await ask({ goal });
  assert.equal(refused.json.outcome, "partial");
  assert.match(refused.json.cannot.join(" "), /other foods/);
  const cleared = await ask({ goal, acceptPartial: true });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.json.outcome, "partial");
  assert.match(cleared.json.cannot.join(" "), /other foods/);
});

test("a cleared goal is built by the server, and clearing contacts nobody", async () => {
  const seen = contacted.length;
  const preset = await ask({ answers: { "you.rents_home": true } });
  assert.deepEqual([preset.status, preset.json.outcome, preset.json.goal.id, preset.json.goal.anyOf.length], [200, "supported", "any", 8]);
  const own = await ask({ goal: sourdough });
  assert.deepEqual(own.json.goal.anyOf, [["sell.market_stall", "make.home_kitchen"]]);
  assert.equal(contacted.length, seen);
});

test("the goal check calls no model for a goal nobody covers, or from the front page", async () => {
  const seen = contacted.length;
  for (const body of [{ text: "Rent out a spare room" }, { text: "Learn the guitar", scenario: "alder-vale" }]) {
    const reply = await call("/api/goal", { body });
    assert.deepEqual([reply.status, reply.json.outcome, reply.json.goal, reply.json.reading], [200, "unsupported", undefined, undefined]);
  }
  const front = await call("/api/goal", { body: { text: "Start a small food business" } });
  assert.deepEqual([front.json.outcome, front.json.reading.engine], ["partial", "pattern"]);
  assert.equal(contacted.length, seen);
  // With the scenario open and the goal covered, the configured model reads it.
  await call("/api/goal", { body: { text: sourdough.text, scenario: "alder-vale" } });
  assert.deepEqual(contacted.slice(seen), ["model"]);
});

const said = (text, channels = ["sell.market_stall"], kitchens = ["make.home_kitchen"]) => ({ text, choices: [channels, kitchens] });
const everyChannel = ["sell.market_stall", "sell.home_pickup", "sell.shipping", "sell.retail_store"];
const bothKitchens = ["make.home_kitchen", "make.shared_kitchen"];

test("a sentence and a selected goal that disagree start nothing and ask which was meant", async () => {
  const cases = [
    ["another channel named", said("Sell my bread only by post")],
    ["the selected channel refused", said("Sell bread, but I do not want a market stall")],
    ["the selected kitchen refused", said("Sell my sourdough, not from my kitchen")],
    ["a named channel dropped", said("Sell bread at a market stall and by post")],
    ["a channel added to the one named", said("Sell bread at a market stall", everyChannel)],
    ["refusal carried across 'and'", said("Sell bread, no market stalls and shipping", ["sell.shipping"])],
    ["asked for and ruled out", said("I want a market stall, I do not want a market stall")],
    ["both tenure statements", said("I rent but I own my home, sell bread at a market stall")],
    ["two amounts either side of 40", said("I bake 20 loaves a week, or 90 loaves a week, to sell at a market stall")],
    ["every kitchen refused", said("Sell bread, not from my kitchen, no shared kitchen", everyChannel, bothKitchens)],
  ];
  await turnedAway(409, cases.map(([name, goal]) => [name, () => ask({ goal, acceptPartial: true })]));
  for (const [name, goal] of cases) {
    const reply = await ask({ goal, acceptPartial: true });
    assert.equal(reply.json.outcome, "clarify", name);
    assert.ok(reply.json.questions.length, name);
  }
});

test("an answer that contradicts the sentence is not applied", async () => {
  const cases = [
    ["I own my house. Sell bread at a market stall", { "you.rents_home": true }],
    ["I rent. Sell bread at a market stall", { "you.rents_home": false }],
    ["I am not a tenant. Sell bread at a market stall", { "you.rents_home": true }],
    ["I bake 100 loaves a week for a market stall", { "you.high_volume": false }],
    ["I bake more than 40 loaves a week for a market stall", { "you.high_volume": false }],
    ["I bake under 20 loaves a week for a market stall", { "you.high_volume": true }],
  ];
  await turnedAway(409, cases.map(([text, answers]) => [text, () => ask({ goal: said(text), answers })]));
  for (const [text, answers] of cases) {
    const agreed = Object.fromEntries(Object.entries(answers).map(([fact, value]) => [fact, !value]));
    const reply = await ask({ goal: said(text), answers: agreed });
    assert.equal(reply.status, 200, `${text}: ${JSON.stringify(reply.json)}`);
  }
});

test("what a sentence leaves open stays the person's choice", async () => {
  const cases = [
    [said("Sell my sourdough", everyChannel, bothKitchens), {}],
    [said("Sell my sourdough", ["sell.shipping"]), { "you.rents_home": true }],
    [said("Sell bread, no market stalls", ["sell.home_pickup", "sell.shipping"]), {}],
    [said("I can't wait to sell bread at a market stall"), {}],
    [said("Sell bread at a market stall from a rented kitchen", ["sell.market_stall"], ["make.shared_kitchen"]), { "you.rents_home": false }],
    [said("I bake about 30 to 50 loaves a week for a market stall"), { "you.high_volume": true }],
    [said("I bake under 100 loaves a week for a market stall"), { "you.high_volume": false }],
  ];
  for (const [goal, answers] of cases) {
    const reply = await ask({ goal, answers });
    assert.equal(reply.status, 200, `${goal.text}: ${JSON.stringify(reply.json)}`);
  }
});

test("a reading is held to the person's words, including a model's", async () => {
  // The stand-in model answers "{}", which reads as every channel: not what was said.
  const reply = await call("/api/goal", { body: { text: sourdough.text, scenario: "alder-vale" } });
  assert.deepEqual([reply.json.outcome, reply.json.goal], ["clarify", undefined]);
  assert.match(reply.json.questions.join(" "), /farmers. market/);
});
