/**
 * Deterministic feasibility, conflict and repair analysis. No model is involved.
 *
 * Rules are conjunctive ("when all of A, then all of B" or "never all of A"), so each
 * goal option has exactly one least set of facts that must be true, found by forward
 * chaining. Three things make a verdict honest:
 *   - an option is only verified once every organisation with a remit over it was read;
 *   - a rule its owner calls unsettled never yields "open";
 *   - an unanswered question about the user is tried both ways.
 */
import type { Goal, Permit, Rule, RuleContract, VocabularyFact } from "./contract.js";
import type { DirectoryEntry } from "./directory.js";

export const MAX_PERMITS = 16;

export interface Problem {
  goal: Goal;
  vocabulary: VocabularyFact[];
  directory: readonly DirectoryEntry[];
  contracts: RuleContract[];
  /** Answers about the user. A circumstance that is absent here is not known. */
  answers: Readonly<Record<string, boolean>>;
}

export interface Derivation {
  fact: string;
  because: string; // rule id
  from: string[];
}

export type Blocker =
  | { kind: "forbidden"; ruleId: string; facts: string[] }
  | { kind: "not_granted"; fact: string; neededBy: string | null };

export interface Route {
  wants: string[];
  needs: string[];
  derivations: Derivation[];
  blockers: Blocker[];
  feasible: boolean;
}

export type ConflictItem = { kind: "rule"; ruleId: string } | { kind: "missing_grant"; fact: string };

export type RepairStep =
  | { kind: "permit"; permitId: string }
  | { kind: "obtain"; fact: string; because: string }
  | { kind: "do"; fact: string };

export interface Repair {
  permits: string[];
  /** The option this set opens, with its ordered steps. */
  route: string[];
  steps: RepairStep[];
  /** Longest chain of dependent approvals; unrelated ones run side by side. */
  days: number;
  fee: number;
  /** For each permit, the permits in this set it has to wait for. */
  after: Record<string, string[]>;
  /** True when every permit in the set has already been requested. */
  requested: boolean;
}

/**
 * open: allowed now. needs_permission: an organisation could unlock it.
 * uncertain: hangs on an unsettled rule. unread: an organisation with a say was not read.
 * depends: the answer turns on something not yet known about you. closed: no permission helps.
 */
export type OptionStatus = "open" | "needs_permission" | "uncertain" | "unread" | "depends" | "closed";

export interface Option {
  key: string;
  wants: string[];
  status: OptionStatus;
  route: Route;
  missing: string[];
  /** Unanswered questions whose answer would change this verdict or its paths. */
  dependsOn: string[];
  repairs: Repair[];
  /** Everything standing in the way today. Each item has to be dealt with, not just one. */
  conflict: ConflictItem[];
}

/** What would change if one rule were lifted. A what-if, never a permission anyone has given. */
export interface RuleImpact {
  ruleId: string;
  /** Options that would then be allowed with no approval at all. */
  opens: number;
  /** Options no permission can reach today that would become reachable. */
  revives: number;
  /** Options that would need fewer approvals or fewer days. */
  shortens: number;
  /** Options this rule currently stands in the way of. */
  blocks: number;
}

export interface Result {
  status: "feasible" | "infeasible" | "unknown";
  /** Why no complete verdict is possible, if it is not. */
  unknown: string[];
  options: Option[];
  /** Every inclusion-minimal set of permissions that opens at least one verified option. */
  repairs: Repair[];
  /** Organisations still to be read before every option is verified. */
  missing: string[];
  questions: string[];
  impact: RuleImpact[];
}

interface World {
  rules: Rule[];
  granted: Set<string>;
  grantFacts: Set<string>;
}

export function route(wants: string[], world: World): Route {
  const facts = new Set(wants);
  const derivations: Derivation[] = [];
  const requires = world.rules.filter((r) => r.type === "require");
  for (let changed = true; changed; ) {
    changed = false;
    for (const rule of requires) {
      if (!rule.when.every((f) => facts.has(f))) continue;
      for (const fact of rule.then) {
        if (facts.has(fact)) continue;
        facts.add(fact);
        derivations.push({ fact, because: rule.id, from: [...rule.when] });
        changed = true;
      }
    }
  }
  const blockers: Blocker[] = [];
  for (const rule of world.rules) {
    // A permission already held counts too, so two approvals that exclude each other show up.
    if (rule.type === "forbid" && rule.when.some((f) => facts.has(f)) && rule.when.every((f) => facts.has(f) || world.granted.has(f))) {
      blockers.push({ kind: "forbidden", ruleId: rule.id, facts: [...rule.when] });
    }
  }
  for (const fact of facts) {
    if (!world.grantFacts.has(fact) || world.granted.has(fact)) continue;
    blockers.push({ kind: "not_granted", fact, neededBy: derivations.find((d) => d.fact === fact)?.because ?? null });
  }
  return { wants: [...wants], needs: [...facts], derivations, blockers, feasible: blockers.length === 0 };
}

/**
 * Applies a set of permits in an order that respects prerequisites, or returns null. A grant
 * can set off a rule that blocks another permit's prerequisites, so order can matter: if the
 * first eligible choice leads nowhere, the others are tried.
 */
function apply(world: World, set: Permit[]): { world: World; order: Permit[]; after: Record<string, string[]> } | null {
  const deadEnds = new Set<string>();
  const arrange = (current: World, order: Permit[]): { world: World; order: Permit[] } | null => {
    if (order.length === set.length) return { world: current, order };
    const key = order.map((p) => p.id).sort().join();
    if (deadEnds.has(key)) return null;
    for (const permit of set) {
      if (order.includes(permit) || (permit.prerequisites.length > 0 && !route(permit.prerequisites, current).feasible)) continue;
      const done = arrange(grant(current, permit), [...order, permit]);
      if (done) return done;
    }
    deadEnds.add(key);
    return null;
  };
  const arranged = arrange(world, []);
  if (!arranged) return null;
  // A permit waits for every earlier one without which its prerequisites would not hold.
  const after: Record<string, string[]> = {};
  arranged.order.forEach((permit, i) => {
    const before = arranged.order.slice(0, i);
    after[permit.id] = permit.prerequisites.length
      ? before.filter((earlier) => !route(permit.prerequisites, before.filter((p) => p !== earlier).reduce(grant, world)).feasible).map((p) => p.id)
      : [];
  });
  return { ...arranged, after };
}

function grant(world: World, permit: Permit): World {
  const effect = permit.effect;
  return effect.kind === "waive"
    ? { ...world, rules: world.rules.filter((r) => r.id !== effect.ruleId) }
    : { ...world, granted: new Set([...world.granted, effect.fact]) };
}

/** Permits that could touch an option. Anything else can never help it, so it is not searched. */
export function relevantPermits(wants: string[], world: World, permits: Permit[]): Permit[] {
  const facts = new Set(route(wants, world).needs);
  const picked = new Set<Permit>();
  for (let grew = true; grew; ) {
    grew = false;
    for (const permit of permits) {
      if (picked.has(permit)) continue;
      const effect = permit.effect;
      const rule = effect.kind === "waive" ? world.rules.find((r) => r.id === effect.ruleId) : undefined;
      const touches = effect.kind === "grant" ? facts.has(effect.fact) : rule !== undefined && rule.when.every((f) => facts.has(f) || world.granted.has(f));
      if (!touches) continue;
      picked.add(permit);
      for (const fact of route(permit.prerequisites, world).needs) facts.add(fact);
      grew = true;
    }
  }
  return permits.filter((p) => picked.has(p));
}

function* combinations<T>(items: T[], size: number, start = 0, picked: T[] = []): Generator<T[]> {
  if (picked.length === size) {
    yield [...picked];
    return;
  }
  for (let i = start; i <= items.length - (size - picked.length); i++) {
    picked.push(items[i] as T);
    yield* combinations(items, size, i + 1, picked);
    picked.pop();
  }
}

function steps(order: Permit[], opened: Route, circumstances: Set<string>): RepairStep[] {
  const out: RepairStep[] = order.map((p) => ({ kind: "permit", permitId: p.id }));
  const granted = new Set(order.flatMap((p) => (p.effect.kind === "grant" ? [p.effect.fact] : [])));
  // Derivations run from the goal outwards, so the user gets things in the reverse order.
  for (const d of [...opened.derivations].reverse()) {
    if (!granted.has(d.fact)) out.push({ kind: "obtain", fact: d.fact, because: d.because });
  }
  for (const fact of opened.wants) if (!circumstances.has(fact)) out.push({ kind: "do", fact });
  return out;
}

/** Every inclusion-minimal set of permits that opens the option in every one of the worlds. */
function minimalSets(world: World, permits: Permit[], opens: (w: World) => boolean): Permit[][] {
  const found: Permit[][] = [];
  for (let size = 1; size <= permits.length; size++) {
    for (const set of combinations(permits, size)) {
      if (found.some((f) => f.every((p) => set.includes(p)))) continue;
      const applied = apply(world, set);
      if (applied && opens(applied.world)) found.push(applied.order);
    }
  }
  return found;
}

export function solve(problem: Problem): Result {
  const { goal, vocabulary, directory, contracts, answers } = problem;
  const rules = contracts.flatMap((c) => c.rules);
  const permits = contracts.flatMap((c) => c.permits);
  const read = new Set(contracts.map((c) => c.organisation.id));
  const unread = directory.filter((entry) => !read.has(entry.id));

  const problems: string[] = [];
  const declared = new Set(contracts.flatMap((c) => c.facts.map((f) => f.id)));
  const known = new Set([...vocabulary.map((v) => v.id), ...declared]);
  // A permission named by an organisation not read yet is expected, not an error.
  const pendingFact = (fact: string): boolean => unread.some((o) => fact.startsWith(`${o.id}.`));
  const referenced = rules.flatMap((r) => [...r.when, ...r.then]);
  const grantFacts = new Set([...declared, ...referenced.filter(pendingFact)]);
  if (!goal.anyOf.length || goal.anyOf.some((w) => !w.length)) problems.push("The goal is empty");
  for (const fact of new Set(goal.anyOf.flat())) if (!known.has(fact)) problems.push(`Goal uses unknown fact ${fact}`);
  for (const rule of rules) {
    for (const fact of [...rule.when, ...rule.then]) {
      if (!known.has(fact) && !pendingFact(fact)) problems.push(`Rule ${rule.id} uses unknown fact ${fact}`);
    }
  }

  // Exceptions already approved by their owners are part of the current world.
  const waived = new Set(rules.filter((r) => r.status === "waived").map((r) => r.id));
  const granted = new Set<string>();
  for (const p of permits) {
    if (p.status !== "approved") continue;
    if (p.effect.kind === "waive") waived.add(p.effect.ruleId);
    else granted.add(p.effect.fact);
  }
  const world: World = { rules: rules.filter((r) => !waived.has(r.id)), granted, grantFacts };
  const open = permits.filter((p) => p.status === "available" || p.status === "pending" || p.status === "stale");

  const circumstances = new Set(vocabulary.filter((v) => v.kind === "circumstance").map((v) => v.id));
  const unanswered = [...circumstances].filter((f) => !(f in answers) && referenced.includes(f));
  const yes = [...circumstances].filter((f) => answers[f] === true);
  // Every way the unanswered questions could be answered.
  const cases: string[][] = unanswered.reduce<string[][]>((all, fact) => [...all, ...all.map((c) => [...c, fact])], [yes]);

  const missingFor = (facts: string[]): string[] =>
    unread.filter((o) => facts.some((f) => o.scope.includes(f) || f.startsWith(`${o.id}.`))).map((o) => o.id);

  let tooMany = false;
  function evaluate(wants: string[], extra: string[], world: World): { status: OptionStatus; route: Route; missing: string[]; sets: Permit[][] } {
    const facts = [...wants, ...extra];
    const settled: World = { ...world, rules: world.rules.filter((r) => r.certainty === "settled") };
    const hard: World = { rules: settled.rules.filter((r) => !r.waivable), granted: world.granted, grantFacts };
    const now = route(facts, world);
    const result = (status: OptionStatus, missing: string[] = [], sets: Permit[][] = []) => ({ status, route: now, missing, sets });
    // A hard, settled prohibition stays whatever anyone else turns out to say.
    if (route(facts, hard).blockers.some((b) => b.kind === "forbidden")) return result("closed");
    const relevant = relevantPermits(facts, world, open);
    const missing = missingFor([...now.needs, ...relevant.flatMap((p) => route(p.prerequisites, world).needs)]);
    if (missing.length) return result("unread", missing);
    if (now.feasible) return result("open");
    if (route(facts, settled).feasible) return result("uncertain");
    if (relevant.length > MAX_PERMITS) {
      tooMany = true;
      return result("uncertain");
    }
    const sets = minimalSets(world, relevant, (w) => route(facts, w).feasible);
    if (sets.length) return result("needs_permission", [], sets);
    const ifSettled = minimalSets(settled, relevant, (w) => route(facts, w).feasible);
    return result(ifSettled.length ? "uncertain" : "closed");
  }

  const byId = new Map(permits.map((p) => [p.id, p]));
  const makeRepair = (wants: string[], extra: string[], set: Permit[], w: World = world): Repair => {
    const applied = apply(w, set) as NonNullable<ReturnType<typeof apply>>;
    const finish = new Map<string, number>();
    for (const p of applied.order) finish.set(p.id, p.days + Math.max(0, ...(applied.after[p.id] ?? []).map((id) => finish.get(id) ?? 0)));
    return {
      permits: applied.order.map((p) => p.id),
      route: wants,
      steps: steps(applied.order, route([...wants, ...extra], applied.world), circumstances),
      days: Math.max(0, ...finish.values()),
      fee: applied.order.reduce((sum, p) => sum + p.fee, 0),
      after: applied.after,
      requested: applied.order.every((p) => byId.get(p.id)?.status === "pending"),
    };
  };

  const options: Option[] = goal.anyOf.map((wants) => {
    const evaluated = cases.map((extra) => evaluate(wants, extra, world));
    const first = evaluated[0] as (typeof evaluated)[number];
    const same = evaluated.every((e) => e.status === first.status);
    let status: OptionStatus = same ? first.status : "depends";
    // Unread organisations come before questions: reading them may settle the matter.
    const missing = [...new Set(evaluated.flatMap((e) => e.missing))];
    if (missing.length) status = "unread";
    let sets: Permit[][] = [];
    if (status === "needs_permission") {
      // A path is offered only if it works however the open questions are answered.
      if (cases.length === 1) sets = first.sets;
      else {
        const candidates = open.filter((p) => evaluated.some((e) => e.sets.some((s) => s.some((q) => q.id === p.id))));
        sets = minimalSets(world, candidates, (w) => cases.every((extra) => route([...wants, ...extra], w).feasible));
      }
      if (!sets.length) status = "depends";
    }
    // Ask when the answer changes either the verdict or what would have to be approved.
    const dependsOn =
      status !== "unread" && cases.length > 1
        ? unanswered.filter((fact) =>
            cases.some((extra, i) => {
              if (extra.includes(fact)) return false;
              const other = cases.findIndex((c) => c.length === extra.length + 1 && c.includes(fact) && extra.every((f) => c.includes(f)));
              const a = evaluated[i] as (typeof evaluated)[number];
              const b = evaluated[other] as (typeof evaluated)[number];
              return a.status !== b.status || JSON.stringify(a.sets.map((s) => s.map((p) => p.id))) !== JSON.stringify(b.sets.map((s) => s.map((p) => p.id)));
            }),
          )
        : [];
    return {
      key: wants.join("+"),
      wants,
      status,
      route: first.route,
      missing,
      dependsOn,
      repairs: sets.map((set) => makeRepair(wants, yes, set)).sort(byEffort),
      conflict:
        status === "open" || status === "unread"
          ? []
          : first.route.blockers.map((b): ConflictItem => (b.kind === "forbidden" ? { kind: "rule", ruleId: b.ruleId } : { kind: "missing_grant", fact: b.fact })),
    };
  });

  // A set that contains a smaller working set (for another option) is not minimal for the goal.
  const all = options.flatMap((o) => o.repairs).sort((a, b) => a.permits.length - b.permits.length || byEffort(a, b));
  const repairs: Repair[] = [];
  for (const repair of all) if (!repairs.some((r) => r.permits.every((id) => repair.permits.includes(id)))) repairs.push(repair);
  repairs.sort(byEffort);

  // Sensitivity: lift one rule at a time and solve again. Only rules now in some option's way can matter.
  const inTheWay = (option: Option, ruleId: string): boolean =>
    option.route.blockers.some((b) => (b.kind === "forbidden" ? b.ruleId === ruleId : b.neededBy === ruleId));
  // The cheapest way to an option in a given world: [approvals, days], or null if there is none.
  const cost = (wants: string[], w: World): [number, number] | null => {
    const evaluated = cases.map((extra) => evaluate(wants, extra, w));
    if (evaluated.some((e) => e.status !== "open" && e.status !== "needs_permission")) return null;
    if (evaluated.every((e) => e.status === "open")) return [0, 0];
    const candidates = open.filter((p) => evaluated.some((e) => e.sets.some((s) => s.some((q) => q.id === p.id))));
    const sets = minimalSets(w, candidates, (x) => cases.every((extra) => route([...wants, ...extra], x).feasible));
    if (!sets.length) return null;
    const repairs = sets.map((set) => makeRepair(wants, yes, set, w));
    return [Math.min(...repairs.map((r) => r.permits.length)), Math.min(...repairs.map((r) => r.days))];
  };
  const judged = options.filter((o) => o.status !== "unread" && o.status !== "open");
  const before = new Map(judged.map((o) => [o.key, cost(o.wants, world)]));
  const impact: RuleImpact[] = world.rules
    .filter((rule) => judged.some((o) => inTheWay(o, rule.id)))
    .map((rule) => {
      const without: World = { ...world, rules: world.rules.filter((r) => r !== rule) };
      const row: RuleImpact = { ruleId: rule.id, opens: 0, revives: 0, shortens: 0, blocks: judged.filter((o) => inTheWay(o, rule.id)).length };
      for (const option of judged) {
        const was = before.get(option.key) ?? null;
        const now = cost(option.wants, without);
        if (!now) continue;
        if (now[0] === 0) row.opens++;
        else if (!was) row.revives++;
        else if (now[0] < was[0] || now[1] < was[1]) row.shortens++;
      }
      return row;
    });
  impact.sort((a, b) => b.opens + b.revives + b.shortens - (a.opens + a.revives + a.shortens) || b.opens + b.revives - (a.opens + a.revives) || b.blocks - a.blocks || a.ruleId.localeCompare(b.ruleId));

  const missing = [...new Set(options.flatMap((o) => o.missing))];
  const questions = [...new Set(options.flatMap((o) => o.dependsOn))];
  const unknown = [...problems];
  if (tooMany) unknown.push(`More than ${MAX_PERMITS} relevant permits; exhaustive search refused`);
  const anyOpen = options.some((o) => o.status === "open");
  if (!anyOpen) {
    for (const id of missing) unknown.push(`Rules from ${id} have not been read`);
    for (const fact of questions) unknown.push(`Not yet known: ${vocabulary.find((v) => v.id === fact)?.label ?? fact}`);
  }
  // With unintelligible rules, neither "possible" nor "impossible" is claimed.
  if (problems.length) {
    return { status: "unknown", unknown, options: options.map((o) => ({ ...o, status: "unread", repairs: [] })), repairs: [], missing, questions, impact: [] };
  }
  const unsure = options.some((o) => o.status === "unread" || o.status === "depends" || o.status === "uncertain");
  return { status: anyOpen ? "feasible" : repairs.length || !unsure ? "infeasible" : "unknown", unknown, options, repairs, missing, questions, impact };
}

const byEffort = (a: Repair, b: Repair): number => a.days - b.days || a.fee - b.fee || a.permits.length - b.permits.length || a.permits.join().localeCompare(b.permits.join());
