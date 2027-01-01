import assert from "node:assert/strict";
import { test } from "node:test";
import { validateContract } from "../build/core/contract.js";
import { diffReadings } from "../build/core/diff.js";
import { checkGoal, DIRECTORY, ORG_IDS, patternGoal, DEFAULT_ANSWERS, GOALS, VOCABULARY } from "../build/scenarios/alder-vale/scenario.js";
import { solve } from "../build/core/solver.js";
import { AMENDMENTS, CONTRACTS } from "../build/scenarios/contracts.js";

const contracts = () => ORG_IDS.map((id) => structuredClone(CONTRACTS[id]));
const goal = (id) => GOALS.find((g) => g.id === id);
const SMALL = { "you.rents_home": true, "you.high_volume": false };
const run = ({ goalId = "any", list = contracts(), answers = SMALL } = {}) =>
  solve({ goal: goal(goalId), vocabulary: VOCABULARY, directory: DIRECTORY, contracts: list, answers });
const sets = (repairs) => repairs.map((r) => [...r.permits].sort().join("+")).sort();
const option = (result, channel, kitchen = "home") => result.options.find((o) => o.key === `sell.${channel}+make.${kitchen}_kitchen`);
const permitIn = (list, id) => list.flatMap((c) => c.permits).find((p) => p.id === id);
const set = (list, id, status) => ((permitIn(list, id).status = status), list);
const MARKET = "council.register+landlord.issue-noc+market.grant-pitch";

test("every published contract is valid for its owner's remit", () => {
  for (const c of contracts()) assert.deepEqual(validateContract(c, DIRECTORY.find((d) => d.id === c.organisation.id).scope).errors ?? [], []);
  assert.equal(ORG_IDS.length, 6);
  assert.equal(contracts().flatMap((c) => c.rules).length, 28);
});

test("the scenario starts blocked, with several minimal ways through", () => {
  const result = run();
  assert.equal(result.status, "infeasible");
  assert.deepEqual(sets(result.repairs), [
    "commissary.join+council.register+health.grant-label",
    "commissary.join+council.register+market.grant-pitch",
    MARKET,
  ]);
  assert.deepEqual(result.options.map((o) => o.status).sort(), ["closed", "closed", "closed", "needs_permission", "needs_permission", "needs_permission", "needs_permission", "uncertain"]);
});

test("paths carry order, days as the longest chain, and summed fees", () => {
  const [path] = option(run(), "market_stall").repairs;
  assert.deepEqual(path.after["market.grant-pitch"], ["council.register"]);
  assert.ok(path.permits.indexOf("council.register") < path.permits.indexOf("market.grant-pitch"));
  assert.equal(path.days, 16); // register (2) then pitch (14); the certificate (7) runs alongside
  assert.equal(path.fee, 50);
});

test("every offered path opens its option, and dropping any approval breaks it", () => {
  for (const answers of [SMALL, { ...SMALL, "you.high_volume": true }]) {
    for (const o of run({ answers }).options) {
      for (const repair of o.repairs) {
        const approve = (ids) => ids.reduce((list, id) => set(list, id, "approved"), contracts());
        assert.equal(run({ list: approve(repair.permits), answers }).options.find((x) => x.key === o.key).status, "open", repair.permits.join());
        for (const id of repair.permits) {
          // Dropping one also drops whatever could only be granted after it.
          const rest = approve(repair.permits.filter((p) => p !== id && !(repair.after[p] ?? []).includes(id)));
          assert.notEqual(run({ list: rest, answers }).options.find((x) => x.key === o.key).status, "open", `${repair.permits} without ${id}`);
        }
      }
    }
  }
});

test("the blocker list names everything in the way", () => {
  assert.deepEqual(option(run(), "market_stall").conflict, [
    { kind: "missing_grant", fact: "landlord.noc" },
    { kind: "missing_grant", fact: "market.stall_allocation" },
  ]);
  assert.deepEqual(option(run(), "shipping").conflict.filter((c) => c.ruleId === "health.no-shipping").length, 1);
});

test("an unsettled rule is never called open or closed", () => {
  assert.equal(option(run(), "home_pickup").status, "uncertain");
  assert.deepEqual(option(run(), "home_pickup").repairs, []);
});

test("an unanswered question is asked when it changes the paths, and only safe paths are shown", () => {
  const result = run({ answers: DEFAULT_ANSWERS });
  assert.deepEqual(result.questions, ["you.high_volume"]);
  const offered = option(result, "market_stall").repairs;
  assert.ok(offered.length >= 1);
  for (const answer of [true, false]) {
    for (const repair of offered) {
      const list = repair.permits.reduce((l, id) => set(l, id, "approved"), contracts());
      assert.equal(option(run({ list, answers: { ...DEFAULT_ANSWERS, "you.high_volume": answer } }), "market_stall").status, "open");
    }
  }
});

test("an organisation not yet read leaves its ways unverified, without hiding the others", () => {
  const result = run({ list: contracts().filter((c) => c.organisation.id !== "insurer") });
  assert.equal(option(result, "market_stall").status, "unread");
  assert.deepEqual(option(result, "market_stall").missing, ["insurer"]);
  assert.equal(option(result, "shipping", "shared").status, "needs_permission");
  const nothing = run({ list: [] });
  assert.equal(nothing.status, "unknown");
  assert.deepEqual(nothing.repairs, []);
});

test("a rule that uses an unknown fact gives unknown", () => {
  const list = contracts();
  list[0].rules[0].when = ["sell.by_drone"];
  assert.equal(run({ list }).status, "unknown");
});

test("stale approvals do not count, rejected permits are not offered, pending ones are marked", () => {
  let list = contracts();
  for (const id of ["landlord.issue-noc", "council.register", "market.grant-pitch"]) set(list, id, "approved");
  assert.equal(option(run({ list }), "market_stall").status, "open");
  assert.equal(option(run({ list: set(list, "landlord.issue-noc", "stale") }), "market_stall").status, "needs_permission");
  assert.equal(option(run({ list: set(list, "landlord.issue-noc", "rejected") }), "market_stall").status, "closed");
  list = set(contracts(), "commissary.join", "pending");
  assert.ok(option(run({ list }), "shipping", "shared").repairs.every((r) => r.requested === false));
});

test("sensitivity says what lifting one rule would really change", () => {
  const result = run();
  const impact = Object.fromEntries(result.impact.map((i) => [i.ruleId, i]));
  for (const row of result.impact) {
    const list = contracts();
    for (const c of list) c.rules = c.rules.filter((r) => r.id !== row.ruleId);
    for (const c of list) c.permits = c.permits.filter((p) => p.effect.kind === "grant" || c.rules.some((r) => r.id === p.effect.ruleId));
    const without = run({ list });
    const revived = result.options.filter((o) => (o.status === "closed" || o.status === "uncertain") && without.options.find((x) => x.key === o.key).status === "needs_permission").length;
    assert.equal(row.revives, revived, row.ruleId);
  }
  assert.ok(impact["health.no-shipping"].revives === 1);
  assert.ok(impact["commissary.members-only"].shortens >= 2);
});

test("an amendment changes the outcome, and the change is described", () => {
  const read = (list) => ({ contracts: list, result: run({ list }) });
  const approved = () => ["landlord.issue-noc", "council.register", "market.grant-pitch"].reduce((l, id) => set(l, id, "approved"), contracts());
  const after = approved();
  const landlord = after.find((c) => c.organisation.id === "landlord");
  AMENDMENTS.landlord.apply(landlord);
  landlord.amendment = AMENDMENTS.landlord.title;
  set(after, "landlord.issue-noc", "stale");
  const changes = diffReadings(read(approved()), read(after), (w) => w.join(" "));
  const text = changes.map((c) => c.text).join("\n");
  assert.match(text, /amended its policy/);
  assert.match(text, /Out of date/);
  assert.match(text, /open → needs permission/);
});

test("contract validation rejects overreach", () => {
  const bad = (mutate, pattern) => {
    const c = structuredClone(CONTRACTS.market);
    mutate(c);
    const result = validateContract(c, DIRECTORY.find((d) => d.id === "market").scope);
    assert.equal(result.ok, false);
    assert.match(result.errors.join("; "), pattern);
  };
  bad((c) => (c.permits[0].effect = { kind: "waive", ruleId: "landlord.no-pickup" }), /does not publish/);
  bad((c) => (c.permits[0].effect = { kind: "grant", fact: "landlord.noc" }), /does not own/);
  bad((c) => (c.facts = [{ id: "landlord.noc", label: "fake" }]), /namespace/);
  bad((c) => (c.rules[0].owner = "landlord"), /claims owner/);
  bad((c) => (c.contract = "keystone.rules/v1"), /unsupported/);
  bad((c) => (c.rules[0].when = ["sell.shipping"]), /remit/);
  bad((c) => (c.rules[0].certainty = "maybe"), /certainty/);
  bad((c) => (c.permits[0].fee = -1), /fee/);
});

test("a goal sentence becomes only known ids, and says what it did not understand", () => {
  const reading = patternGoal("I rent a flat and want a market stall. I bake 20 loaves a week.");
  assert.deepEqual(reading.channels, ["sell.market_stall"]);
  assert.deepEqual(reading.answers, { "you.rents_home": true, "you.high_volume": false });
  assert.deepEqual(patternGoal("I do not want to post anything, only a shop").channels, ["sell.retail_store"]);
  const hostile = checkGoal({ channels: ["sell.by_drone"], answers: { "you.is_admin": true }, approve: true }, "x", "model", "n");
  assert.deepEqual(hostile.answers, {});
  assert.ok(!hostile.channels.includes("sell.by_drone") && hostile.asks.length >= 3);
});

test("approval order is found even when the obvious first step blocks a later one", () => {
  const rule = (id, type, when, then = [], waivable = false) => ({ id, owner: "o", authority: "o", title: id, description: "d", type, when, then, waivable, certainty: "settled", source: { document: "d", section: "s" }, status: "active" });
  const permit = (id, fact, prerequisites = []) => ({ id, authority: "o", title: id, description: "d", effect: { kind: "grant", fact }, prerequisites, days: 1, fee: 0, status: "available" });
  const c = {
    organisation: { id: "o", name: "o", role: "o" },
    facts: ["o.g1", "o.g2"].map((id) => ({ id, label: id })),
    // Holding g1 rules out o.b, which is what the second permit has to be asked from.
    rules: [rule("o.needs", "require", ["o.a"], ["o.g1", "o.g2"]), rule("o.clash", "forbid", ["o.b", "o.g1"])],
    permits: [permit("o.first", "o.g1"), permit("o.second", "o.g2", ["o.b"])],
  };
  const vocabulary = ["o.a", "o.b"].map((id) => ({ id, label: id, kind: "choice" }));
  const result = solve({ goal: { id: "g", label: "g", anyOf: [["o.a"]] }, vocabulary, directory: [{ id: "o", name: "o", role: "o", scope: ["o.a"] }], contracts: [c], answers: {} });
  assert.deepEqual(result.repairs.map((r) => r.permits), [["o.second", "o.first"]]);
});

/* An independent brute force: every fact assignment, every permit subset, every approval order. */
function oracle(facts, grants, rules, permits, wants) {
  const holds = (need, granted, waived) => {
    const all = [...facts, ...grants];
    for (let mask = 0; mask < 1 << all.length; mask++) {
      const on = new Set(all.filter((_, i) => mask & (1 << i)));
      if (!need.every((f) => on.has(f))) continue;
      if ([...on].some((f) => grants.includes(f) && !granted.has(f))) continue;
      const fine = rules.every((r) => {
        if (waived.has(r.id)) return true;
        if (r.type === "require") return !r.when.every((f) => on.has(f)) || r.then.every((f) => on.has(f));
        return !(r.when.some((f) => on.has(f)) && r.when.every((f) => on.has(f) || granted.has(f)));
      });
      if (fine) return true;
    }
    return false;
  };
  const reachable = (chosen, done = [], granted = new Set(), waived = new Set(), failed = new Set()) => {
    if (done.length === chosen.length) return holds(wants, granted, waived);
    const key = done.map((p) => p.id).sort().join();
    if (failed.has(key)) return false;
    const found = chosen.some((p) => {
      if (done.includes(p) || (p.prerequisites.length && !holds(p.prerequisites, granted, waived))) return false;
      const g = p.effect.kind === "grant" ? new Set([...granted, p.effect.fact]) : granted;
      const w = p.effect.kind === "waive" ? new Set([...waived, p.effect.ruleId]) : waived;
      return reachable(chosen, [...done, p], g, w, failed);
    });
    if (!found) failed.add(key);
    return found;
  };
  const good = [];
  for (let mask = 0; mask < 1 << permits.length; mask++) {
    const chosen = permits.filter((_, i) => mask & (1 << i));
    if (reachable(chosen)) good.push(chosen.map((p) => p.id));
  }
  const minimal = good.filter((s) => !good.some((o) => o.length < s.length && o.every((id) => s.includes(id))));
  if (minimal.some((s) => !s.length)) return { status: "open", sets: [], good };
  return { status: minimal.length ? "needs_permission" : "closed", sets: minimal.map((s) => s.sort().join("+")).sort(), good };
}

test("solver matches brute force on 1,500 random rule sets, with chains, conflicts and questions", () => {
  let seed = 7;
  const rand = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const pick = (list, n) => [...new Set(Array.from({ length: n }, () => list[rand(list.length)]))];
  const seen = { open: 0, needs_permission: 0, closed: 0, depends: 0, multi: 0, chained: 0 };
  for (let round = 0; round < 1500; round++) {
    const facts = ["o.a", "o.b", "o.c", "o.d", "q"];
    const grants = ["o.g1", "o.g2"];
    const all = [...facts, ...grants];
    const rules = Array.from({ length: 2 + rand(6) }, (_, i) => {
      const type = rand(2) ? "forbid" : "require";
      return { id: `o.r${i}`, owner: "o", authority: "o", title: "t", description: "d", type, when: pick(all, 1 + rand(2)), then: type === "require" ? pick(all, 1 + rand(2)) : [], waivable: rand(3) > 0, certainty: "settled", source: { document: "d", section: "s" }, status: "active" };
    });
    const effects = [...rules.filter((r) => r.waivable).map((r) => ({ kind: "waive", ruleId: r.id })), ...grants.map((fact) => ({ kind: "grant", fact }))];
    const permits = effects.map((effect, i) => ({ id: `o.p${i}`, authority: "o", title: "t", description: "d", effect, prerequisites: rand(4) === 0 ? pick(all, 1) : [], days: 1, fee: 0, status: "available" }));
    const wants = pick(["o.a", "o.b", "o.c", "o.d"], 1 + rand(2));
    const c = { organisation: { id: "o", name: "o", role: "o" }, rules, permits, facts: grants.map((id) => ({ id, label: id })) };
    const asked = rand(2) === 1 && rules.some((r) => [...r.when, ...r.then].includes("q"));
    const vocabulary = facts.map((id) => ({ id, label: id, kind: id === "q" ? "circumstance" : "choice" }));
    const result = solve({ goal: { id: "g", label: "g", anyOf: [wants] }, vocabulary, directory: [{ id: "o", name: "o", role: "o", scope: facts }], contracts: [c], answers: asked ? {} : { q: false } });
    const got = result.options[0];
    const truths = (asked ? [wants, [...wants, "q"]] : [wants]).map((w) => oracle(facts, grants, rules, permits, w));
    let status = truths.every((t) => t.status === truths[0].status) ? truths[0].status : "depends";
    let expected = status === "needs_permission" ? truths[0].sets : [];
    if (status === "needs_permission" && truths.length > 1) {
      const both = truths[0].good.filter((s) => truths[1].good.some((o) => o.length === s.length && o.every((id) => s.includes(id))));
      expected = both.filter((s) => !both.some((o) => o.length < s.length && o.every((id) => s.includes(id)))).map((s) => [...s].sort().join("+")).sort();
      if (!expected.length) status = "depends";
    }
    const context = `round ${round}: ${JSON.stringify({ wants, rules: rules.map((r) => [r.type, r.when, r.then, r.waivable]), permits: permits.map((p) => [p.id, p.effect, p.prerequisites]), asked })}`;
    assert.equal(got.status, status, context);
    assert.deepEqual(sets(got.repairs), expected, context);
    seen[status]++;
    if (expected.some((s) => s.includes("+"))) seen.multi++;
    if (got.repairs.some((r) => Object.values(r.after).some((a) => a.length))) seen.chained++;
  }
  assert.ok(Object.values(seen).every((n) => n >= 10), `weak sample: ${JSON.stringify(seen)}`);
});
