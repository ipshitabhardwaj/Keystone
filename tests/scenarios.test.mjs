// The platform and the demonstration scenario stay separate, and unknown goals get no verdict.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { assessGoal } from "../build/server/coverage.js";
import { CONTRACTS } from "../build/scenarios/contracts.js";
import { ORGANISATIONS, SCENARIOS } from "../build/scenarios/index.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(join(ROOT, path), "utf8");
const files = (folder) => readdirSync(join(ROOT, folder), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
const SUBJECT = /sourdough|\bbread|loaf|loaves|bak(e|ed|ing|ery)\b|alder vale|birchwood|cedar mutual|dunmore|millrace|landlord|market stall|kitchen/i;
const [demo] = SCENARIOS;

test("the engine and the page carry nothing about the demonstration", () => {
  for (const file of [...files("src/core"), ...files("src/app"), join(ROOT, "web/app/index.html")]) {
    const code = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(code, SUBJECT, file);
    assert.ok(!/sell\.|make\.|you\.rents|you\.high/.test(code), `${file} names a scenario's facts`);
  }
});

test("a goal is supported only when the scenario's policies are about it", () => {
  const level = (text, opened) => assessGoal(text, SCENARIOS, opened).level;
  assert.equal(level("Sell my sourdough at a market"), "supported");
  assert.equal(level("Start a small food business"), "partial");
  assert.equal(level("Sell cakes at a market"), "partial");
  assert.equal(level("Sell home baked bread in Chandigarh"), "partial");
  for (const unrelated of ["Host a concert in a public park", "Rent out a spare room", "Open a tutoring centre at home", "Learn to play the guitar", "I do not want to sell bread", ""]) {
    assert.equal(level(unrelated), "unsupported", unrelated);
  }
  // Having the demonstration open must not turn an unrelated sentence into its goal.
  assert.equal(level("I want to learn the guitar", demo), "unsupported");
  assert.equal(level("Sell my old car", demo), "unsupported");
  assert.equal(level("only a market stall", demo), "partial");
});

test("an unsupported goal carries no scenario, reading or verdict", () => {
  assert.deepEqual(Object.keys(assessGoal("Rent out a spare room", SCENARIOS)).sort(), ["level", "reason"]);
});

test("what cannot be investigated is said out loud", () => {
  const found = assessGoal("Sell cakes abroad", SCENARIOS);
  assert.equal(found.level, "partial");
  assert.match(found.cannot.join(" "), /other foods/);
  assert.match(found.cannot.join(" "), /across borders/);
  assert.match(found.cannot.join(" "), /simulated/);
});

test("a scenario is complete on its own, and its organisations do not clash", () => {
  assert.equal(new Set(ORGANISATIONS.map((o) => o.id)).size, ORGANISATIONS.length);
  assert.equal(new Set(ORGANISATIONS.map((o) => o.port)).size, ORGANISATIONS.length);
  for (const scenario of SCENARIOS) {
    const known = new Set(scenario.vocabulary.map((v) => v.id));
    for (const fact of [...scenario.axes.flatMap((a) => a.facts), ...scenario.goals.flatMap((g) => g.anyOf.flat()), ...Object.keys(scenario.defaultAnswers)]) assert.ok(known.has(fact), fact);
    for (const { id } of scenario.organisations) assert.equal(CONTRACTS[id].organisation.id, id);
  }
  assert.equal(demo.organisations.length, 6);
  assert.equal(demo.organisations.reduce((n, o) => n + CONTRACTS[o.id].rules.length, 0), 28);
});

test("Keystone's own site is built without any organisation's rules", () => {
  const text = files("dist/keystone").filter((f) => /\.(js|json|hocon|html)$/.test(f)).map((f) => readFileSync(f, "utf8")).join("\n");
  assert.ok(!files("dist/keystone").some((f) => f.endsWith("contracts.js")));
  for (const contract of Object.values(CONTRACTS)) for (const rule of contract.rules) assert.ok(!text.includes(rule.description), rule.id);
});

test("the front page is written for any goal", () => {
  const page = read("web/app/index.html");
  assert.match(page.replace(/<\/?span>/g, ""), /Big plans\. Hidden constraints\. Find your way through\./);
  assert.match(page, /What are you trying to make happen\?/);
  assert.doesNotMatch(page, SUBJECT);
});
