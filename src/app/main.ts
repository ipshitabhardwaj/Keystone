import type { Goal, Permit, Rule, RuleContract } from "../core/contract.js";
import { diffReadings, STATUS_WORDS, termChanges, type Change } from "../core/diff.js";
import type { Admission, GoalRequest, InvestigationRequest, Outcome } from "../core/admission.js";
import { type GoalReading } from "../core/goal.js";
import { describeRule, type Fact, type Interpretation } from "../core/interpret.js";
import { findScenario, ORGANISATIONS, SCENARIOS, type Scenario } from "../scenarios/index.js";
import { solve, type Option, type Repair, type Result } from "../core/solver.js";
import { byId, el } from "./dom.js";
import { Gateway, type Reading, type Stage } from "./gateway.js";
import { drawGraph } from "./graph.js";
import { icon, type IconName } from "./icons.js";
import { session } from "./session.js";

/** How many organisations one message may contact: the runtime's own limit. */
const PER_MESSAGE = 4;

/** Null on the front page: nothing is assumed about anyone's goal until one is chosen. */
let scenario: Scenario | null = null;
/** The open scenario. Only code behind an open scenario calls this. */
const open = (): Scenario => {
  if (!scenario) throw new Error("No scenario is open.");
  return scenario;
};
let allOrganisations: { id: string; origin: string }[] = [];
let organisations: { id: string; origin: string }[] = [];
let readings = new Map<string, Reading>();
let goal: Goal = { id: "none", label: "", anyOf: [] };
let answers: Record<string, boolean> = {};
/** A typed goal the person confirmed, kept so that the server can check it again. */
let own: { request: GoalRequest; partial: boolean } | null = null;
let selected = "";
let busy = false;
let investigated = false;
let model: string | null = null;
let changes: Change[] = [];
let agentNote = "";
/** Organisations asked and not read in this investigation. */
let failed = new Set<string>();
/** Organisations brought into this investigation, in the order the rules led to them. */
let discovered = new Map<string, { round: number; why: string; from: string[] }>();
let stages = new Map<string, Stage>();
/** The two readings the current list of changes compares. */
let compared: { before: Snapshot; after: Snapshot } | null = null;
/** Stations already shown, so that only a newly discovered one animates in. */
const shown = new Map<string, number>();
type Snapshot = { contracts: RuleContract[]; result: Result };

function log(text: string): void {
  const list = byId("log");
  list.querySelector(".empty")?.remove();
  const item = el("li");
  item.append(el("time", new Date().toLocaleTimeString()), el("span", text));
  list.prepend(item);
}
const gateway = new Gateway(log);

const published = (): RuleContract[] => [...readings.values()].flatMap((r) => (r.contract ? [r.contract] : []));

/** Rules the visitor confirmed. They live in this page only and can only restrict. */
let ownRules: Rule[] = [];
let ownCount = 0;
const OWN = "you";
function ownContract(): RuleContract[] {
  if (!ownRules.length) return [];
  return [{ contract: "keystone.rules/v2", organisation: { id: OWN, name: "Added by you", role: "Not published by anyone" }, revision: 1, amendment: "", facts: [], rules: ownRules, permits: [] }];
}
const contracts = (): RuleContract[] => [...published(), ...ownContract()];
const allRules = (): Rule[] => contracts().flatMap((c) => c.rules);
const allPermits = (): Permit[] => contracts().flatMap((c) => c.permits);
const orgName = (id: string): string => (id === OWN ? "You" : (ORGANISATIONS.find((d) => d.id === id)?.name ?? id));
const originOf = (id: string): string => organisations.find((o) => o.id === id)?.origin ?? "Nowhere: you added it in this page";
const label = (fact: string): string =>
  open().vocabulary.find((v) => v.id === fact)?.label ?? contracts().flatMap((c) => c.facts).find((f) => f.id === fact)?.label ?? `a permission from ${orgName(fact.split(".")[0] ?? "")}`;
/** An option is made of the scenario's choices: what goes down the side, then across the top. */
const rowOf = (wants: string[]): string => wants.filter((w) => open().axes[0]?.facts.includes(w)).map(label).join(" and ");
const columnOf = (wants: string[]): string => wants.find((w) => open().axes[1]?.facts.includes(w)) ?? "";
const optionName = (wants: string[]): string => {
  const column = columnOf(wants);
  return [rowOf(wants), open().axes[1]?.short?.[column] ?? (column ? label(column) : "")].filter(Boolean).join(", ");
};
const money = (amount: number): string => `${open().currency}${amount}`;

const solveWith = (documents: RuleContract[]): Result => solve({ goal, vocabulary: open().vocabulary, directory: open().organisations, contracts: documents, answers });
const current = (): Result => solveWith(contracts());

// ---------------------------------------------------------------- the agents

/** Which organisations still have to be read, and why. Code decides this, not a model. */
function plan(documents: RuleContract[]): { next: string[]; why: Record<string, string>; from: Record<string, string[]> } {
  const result = solveWith(documents);
  const next = result.missing.filter((id) => !failed.has(id));
  const needs = new Set(result.options.flatMap((o) => o.route.needs));
  const why: Record<string, string> = {};
  const from: Record<string, string[]> = {};
  const rules = documents.flatMap((c) => c.rules);
  for (const id of next) {
    const entry = open().organisations.find((d) => d.id === id);
    const facts = [...needs].filter((f) => entry?.scope.some((s) => s === f) || f.startsWith(`${id}.`));
    const named = facts.slice(0, 2).filter((f) => !f.startsWith(`${id}.`)).map((f) => `“${label(f)}”`);
    const reasons = [named.length ? `it has a say over ${named.join(" and ")}` : "", facts.slice(0, 2).some((f) => f.startsWith(`${id}.`)) ? "a rule requires its permission" : ""];
    why[id] = reasons.filter(Boolean).join(", and ") || "it may issue a permission a path needs";
    // Whose rules require the things this organisation has a say over.
    from[id] = [...new Set(result.options.flatMap((o) => o.route.derivations).filter((d) => facts.includes(d.fact)).map((d) => rules.find((r) => r.id === d.because)?.owner ?? ""))].filter((o) => o && o !== id && o !== OWN);
  }
  return { next, why, from };
}

session.plan = () => {
  if (!scenario || !gateway.admitted) return { instruction: "READ_NEXT=", already_read: [], reasons: { none: "No goal has been cleared by the server, so nobody is asked." } };
  const { next, why } = plan([...gateway.contracts(), ...ownContract()]);
  return {
    instruction: `READ_NEXT=${next.slice(0, PER_MESSAGE).join(",")}`,
    already_read: gateway.contracts().map((c) => c.organisation.id),
    reasons: why,
  };
};
session.evaluate = () => {
  if (!scenario || !gateway.admitted) return { status: "unsupported", reason: "No goal has been cleared by the server, so there is no verdict." };
  const result = solveWith([...gateway.contracts(), ...ownContract()]);
  return {
    goal: goal.label,
    status: result.status,
    unknown: result.unknown,
    options: result.options.map((o) => ({ wants: o.wants, status: o.status })),
    paths: result.repairs.slice(0, 5).map((r) => r.permits),
  };
};

function step(text: string, className = ""): void {
  byId("steps").append(el("li", text, className));
}

/** Asks the server to clear the goal. A refusal throws, before anything else has happened. */
async function clearance(given = answers): Promise<Admission> {
  const preset = open().goals.some((g) => g.id === goal.id);
  if (!preset && !own) throw new Error("This goal has not been confirmed.");
  const request: InvestigationRequest = {
    scenario: open().id,
    goal: preset ? { preset: goal.id } : (own as NonNullable<typeof own>).request,
    answers: given,
    acceptPartial: !preset && !!own?.partial,
  };
  return post<Admission>("api/investigation", request);
}

/** Rounds of discovery: each round reads what the rules of the round before pointed to. */
async function investigate(): Promise<string> {
  gateway.withdraw();
  const admission = await clearance();
  // The solver runs on the server's version of the goal and answers, not the page's.
  goal = admission.goal;
  answers = { ...admission.answers };
  const before = investigated ? { contracts: contracts(), result: current() } : null;
  const first = !investigated;
  gateway.begin(admission);
  failed = new Set();
  discovered = new Map();
  stages = new Map();
  agentNote = "";
  byId("steps").replaceChildren();
  byId("investigation").hidden = false;
  render();
  if (first) reveal("field");
  for (let round = 1; round <= 4; round++) {
    const { next, why, from } = plan([...gateway.contracts(), ...ownContract()]);
    if (!next.length) break;
    const batch = next.slice(0, PER_MESSAGE);
    for (const id of batch) discovered.set(id, { round, why: why[id] as string, from: from[id] ?? [] });
    renderField();
    step(`Round ${round}: asking\n${batch.map((id) => `${orgName(id)}: ${why[id]}.`).join("\n")}`, "round");
    const already = gateway.contracts().map((c) => c.organisation.id);
    const message =
      round === 1
        ? `Investigate my goal: ${goal.label}. Find which organisations have a say and read their rules.`
        : `Continue investigating: ${goal.label}. Already read: ${already.join(", ")}. Read whoever the planner now lists.`;
    const reply = await gateway.ask(message);
    if (model && reply.trim()) agentNote = reply.trim().slice(0, 700);
    // A model may skip someone. The planner notices, asks once by name, and says so.
    let skipped = batch.filter((id) => !gateway.readings().has(id));
    if (model && skipped.length) {
      step(`The agent did not contact ${skipped.map(orgName).join(", ")}. Asking again by name.`);
      await gateway.ask(`Read the rules of ${skipped.join(", ")}.`);
      skipped = batch.filter((id) => !gateway.readings().has(id));
    }
    for (const id of skipped) gateway.missed(id, "not contacted (declined, or no answer)");
    for (const id of batch) {
      const reading = gateway.readings().get(id) as Reading;
      if (!reading.contract) failed.add(id);
      step(reading.contract ? `${orgName(id)} answered: ${reading.contract.rules.length} rules, ${reading.contract.permits.length} permits.` : `${orgName(id)} was not read: ${reading.error}.`, reading.contract ? "ok" : "bad");
    }
    // A first look builds up as it goes. A repeat keeps the last answer until it is complete.
    if (first) readings = gateway.readings();
    render();
  }
  readings = gateway.readings();
  investigated = true;
  const after = { contracts: contracts(), result: current() };
  changes = before ? diffReadings(before, after, optionName) : [];
  compared = before ? { before, after } : null;
  const read = published().length;
  step(`Solver checked ${after.result.options.length} ways against ${allRules().length} rules from ${read} organisations.`, "done");
  byId("read").textContent = "Check again for changes";
  return `${read} organisation${read === 1 ? "" : "s"} read.`;
}

async function work(message: string, task: () => Promise<string>): Promise<void> {
  if (busy) return;
  busy = true;
  byId<HTMLButtonElement>("read").disabled = true;
  byId("status").textContent = message;
  const first = !investigated;
  render();
  try {
    byId("status").textContent = await task();
  } catch (error) {
    console.error(error);
    byId("status").textContent = `Failed: ${(error as Error).message}`;
  } finally {
    busy = false;
    byId<HTMLButtonElement>("read").disabled = false;
    render();
    if (first && investigated) reveal("verdict-section");
    else if (changes.length) reveal("changes");
  }
}

const request = (permitId: string): Promise<void> =>
  work("Sending your request…", async () => {
    const answer = await gateway.requestPermit(permitId);
    log(`${permitId}: ${answer.message}`);
    // Read the owner's own record back rather than trusting the reply.
    await investigate();
    return answer.message;
  });

// ---------------------------------------------------------------- rendering

const calm = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Brings a part of the page into view, without sliding for people who asked for less motion. */
function reveal(id: string): void {
  byId(id).scrollIntoView({ behavior: calm() ? "auto" : "smooth", block: "start" });
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/** An icon and words together, so a state never rests on colour. */
function mark(name: IconName, words: string, className: string): HTMLElement {
  const node = el("span", "", `mark ${className}`);
  node.append(icon(name), el("span", words));
  return node;
}

const PERMIT_WORDS: Record<Permit["status"], string> = { available: "not asked", pending: "approval pending", approved: "approved", rejected: "rejected", stale: "approval out of date" };

function link(text: string, href: string): HTMLAnchorElement {
  const a = el("a", text);
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener";
  return a;
}

function ruleKind(rule: Rule): string {
  if (rule.status === "waived") return "exception approved";
  if (rule.certainty === "unsettled") return "under review";
  return rule.waivable ? "exception possible" : "no exception";
}

function ruleLink(rule: Rule, text = rule.title): HTMLButtonElement {
  const button = el("button", text, "link");
  button.addEventListener("click", () => openRule(rule.id));
  return button;
}

function openRule(ruleId: string): void {
  const rule = allRules().find((r) => r.id === ruleId);
  if (!rule) return;
  byId("rule-title").textContent = rule.title;
  byId("rule-description").textContent = rule.description;
  const logic = rule.type === "forbid" ? `Never: ${rule.when.map(label).join(" and ")}` : `If ${rule.when.map(label).join(" and ")}, then ${rule.then.map(label).join(" and ")}`;
  const details: [string, string][] = [
    ["Organisation", orgName(rule.owner)],
    ["Published at", originOf(rule.owner)],
    ["Source", `${rule.source.document}, ${rule.source.section}`],
    ["As the solver reads it", logic],
    ["Kind", rule.waivable ? `Waivable by ${orgName(rule.authority)}` : "Hard: no exception exists"],
    ["Current status", rule.status === "waived" ? "Exception approved" : rule.certainty === "unsettled" ? "Under review: nothing that depends on it is certain" : "In force"],
    ["Rule id", rule.id],
  ];
  byId("rule-details").replaceChildren(...details.flatMap(([term, value]) => [el("dt", term), el("dd", value)]));
  byId<HTMLDialogElement>("rule").showModal();
}

function setGoal(next: Goal): void {
  gateway.withdraw();
  goal = next;
  selected = "";
  changes = [];
  render();
}

/** For a typed goal, an answer that contradicts the sentence is questioned, not applied. */
async function answer(fact: string, value: boolean | undefined): Promise<void> {
  const next = { ...answers };
  if (value === undefined) delete next[fact];
  else next[fact] = value;
  if (own && !open().goals.some((g) => g.id === goal.id)) {
    const asked = goal;
    try {
      await clearance(next);
    } catch (error) {
      byId("status").textContent = `Not changed. ${(error as Error).message}`;
      return;
    }
    if (goal !== asked) return;
  }
  answers = next;
  changes = [];
  render();
}

let volumeShown = false;
/** Below this width the map of constraints runs downwards. */
const narrow = matchMedia("(max-width: 700px)");

function renderGoals(): void {
  const { goals, vocabulary, defaultAnswers } = open();
  const choices = [...goals, ...(goals.some((g) => g.id === goal.id) ? [] : [goal])];
  byId("goals").replaceChildren(
    ...choices.map((choice) => {
      const button = el("button", choice.label);
      button.setAttribute("role", "radio");
      button.setAttribute("aria-checked", String(choice.id === goal.id));
      button.addEventListener("click", () => setGoal(choice));
      return button;
    }),
  );
  const questions = vocabulary.filter((v) => v.kind === "circumstance").map((fact) => {
    const group = el("fieldset");
    group.dataset["fact"] = fact.id;
    group.append(el("legend", `${fact.label}?`));
    for (const [word, value] of [["Yes", true], ["No", false], ["Not sure", undefined]] as const) {
      const button = el("button", word);
      button.setAttribute("aria-pressed", String(answers[fact.id] === value));
      button.addEventListener("click", () => void answer(fact.id, value));
      group.append(button);
    }
    return group;
  });
  const box = byId("questions");
  // Before an investigation only the question with a preset answer shows; the rest can be added.
  const later = questions.filter((q) => !investigated && !volumeShown && answers[q.dataset["fact"] as string] === undefined && !(q.dataset["fact"] as string in defaultAnswers));
  for (const q of later) q.hidden = true;
  const more = el("button", open().laterQuestions, "text");
  more.addEventListener("click", () => {
    volumeShown = true;
    render();
  });
  box.replaceChildren(...questions, ...(later.length ? [more] : []));
  // Once there is an answer to look at, follow-up questions sit beside what they change.
  const slot = byId(investigated ? "questions-after" : "questions-before");
  if (box.parentElement !== slot) slot.append(box);
}

const WORKING: Record<Stage, [IconName, string]> = {
  consent: ["consent", "waiting for your consent"],
  contacting: ["contacting", "being contacted"],
  reading: ["contacting", "its agent is reading its rules"],
  answered: ["unread", "answer received"],
};

/** The rules and permissions of one organisation that bear on this goal. */
function revealed(contract: RuleContract, result: Result): HTMLElement | null {
  const used = new Set(result.options.flatMap((o) => [
    ...o.route.derivations.map((d) => d.because),
    ...o.route.blockers.flatMap((b) => (b.kind === "forbidden" ? [b.ruleId] : [])),
  ]));
  const offered = new Set(result.repairs.flatMap((r) => r.permits));
  const rules = contract.rules.filter((r) => used.has(r.id));
  const permits = contract.permits.filter((p) => offered.has(p.id) && p.status === "available");
  if (!rules.length && !permits.length) return null;
  const list = el("ul", "", "found");
  for (const rule of rules) {
    const item = el("li");
    item.append(icon("rule"), ruleLink(rule), el("small", `rule, ${ruleKind(rule)}`));
    list.append(item);
  }
  for (const permit of permits) {
    const item = el("li");
    item.append(icon("permission"), el("span", permit.title), el("small", "permission you can ask for"));
    list.append(item);
  }
  return list;
}

function station(id: string, origin: string, result: Result): HTMLElement {
  // While an investigation runs, show what has arrived in this one, not in the last one.
  const stage = busy ? stages.get(id) : undefined;
  const found = discovered.get(id);
  const reading = busy && found ? (stage === "answered" ? gateway.readings().get(id) : undefined) : readings.get(id);
  const contract = reading?.contract;
  const entry = open().organisations.find((d) => d.id === id);
  const needed = result.missing.includes(id);
  let state: string;
  let name: IconName;
  let words: string;
  if (contract) {
    const unsettled = contract.rules.some((r) => r.certainty === "unsettled");
    [state, name, words] = unsettled ? ["uncertain", "uncertain", "read, one rule is under review"] : ["verified", "open", `read at revision ${contract.revision}`];
  } else if (reading) [state, name, words] = ["unavailable", "unavailable", "unavailable"];
  else if (busy && found) [state, name, words] = stage && stage !== "answered" ? [stage, ...WORKING[stage]] : ["queued", "unread", "next to be asked"];
  else if (needed && investigated) [state, name, words] = ["waiting", "unread", "needed, not read yet"];
  else [state, name, words] = ["idle", "unread", investigated && !busy ? "no say in this goal" : "not asked yet"];

  const card = el("article", "", `card org ${state}`);
  card.dataset["org"] = id;
  card.dataset["state"] = state;
  const dot = el("span", "", "dot");
  dot.append(icon(name, 18));
  const head = el("header");
  head.append(el("h3", entry?.name ?? id), el("p", entry?.role ?? "", "meta"), el("p", words, "state"));
  card.append(dot, head);
  if (found) {
    // The page redraws as events arrive; an entrance already under way carries on where it was.
    const since = Date.now() - (shown.get(id) ?? shown.set(id, Date.now()).get(id)!);
    if (since < 500) {
      card.classList.add("arriving");
      card.style.animationDelay = `-${since}ms`;
    }
    const led = found.from.length ? ` Led here by a rule from ${found.from.map(orgName).join(" and ")}.` : "";
    card.append(el("p", `Why ask: ${found.why}.${led}`, "why"));
  }
  if (contract) {
    if (contract.amendment) card.append(el("p", `Amended: ${contract.amendment}`, "amended"));
    const list = revealed(contract, result);
    if (list && investigated) {
      // Once the answer is on screen, the evidence folds away behind its count.
      const evidence = el("details", "", "evidence");
      evidence.append(el("summary", `What it revealed: ${plural(list.childElementCount, "item")} on your goal`), list);
      card.append(evidence);
    } else if (list) card.append(list);
    const answered = contract.permits.filter((p) => p.status !== "available");
    if (answered.length) {
      const decisions = el("ul", "", "decisions");
      for (const permit of answered) {
        const item = el("li");
        item.append(mark(permit.status === "available" ? "unread" : permit.status, PERMIT_WORDS[permit.status], permit.status), el("span", permit.title));
        decisions.append(item);
      }
      card.append(decisions);
    }
    const details = el("details");
    details.append(el("summary", `Everything it publishes: ${plural(contract.rules.length, "rule")}, ${plural(contract.permits.length, "permit")}`));
    const all = el("ul", "", "all");
    for (const rule of contract.rules) {
      const item = el("li");
      item.append(ruleLink(rule), el("small", ruleKind(rule)));
      all.append(item);
    }
    details.append(all, el("p", origin, "meta"), link("Open their staff console", `${origin}/`));
    card.append(details);
  } else {
    if (reading) card.append(el("p", `${reading.error}. Anything it has a say over stays unverified.`, "problem"));
    const foot = el("p", "", "meta address");
    foot.append(el("span", `${origin} `), link("Open their staff console", `${origin}/`));
    card.append(foot);
  }
  return card;
}

function renderField(result: Result = current()): void {
  const running = busy || investigated;
  const order = [...organisations].sort((a, b) => (discovered.get(a.id)?.round ?? 9) - (discovered.get(b.id)?.round ?? 9));
  const nodes: HTMLElement[] = [];
  let round = 0;
  for (const { id, origin } of order) {
    const next = discovered.get(id)?.round ?? 9;
    if (running && discovered.size && next !== round) {
      round = next;
      nodes.push(el("h3", next === 1 ? "Asked because of your goal" : next === 9 ? (busy ? "Not asked so far" : "Not needed for this goal") : "Found through what the others require", "round"));
    }
    nodes.push(station(id, origin, result));
  }
  byId("orgs").replaceChildren(...nodes);
  byId("field-title").textContent = busy ? "Investigating" : investigated ? "Who Keystone asked" : "Who may have a say";
  byId("investigation").hidden = !running || !byId("steps").childElementCount;
}

/** The change since the last check, told as cause, damage and remedy. */
function renderChanges(result: Result): void {
  const box = byId("changes");
  box.hidden = !changes.length;
  if (!changes.length) return box.replaceChildren();
  const of = (test: (c: Change) => boolean): Change[] => changes.filter(test);
  const policy = of((c) => c.kind === "policy" || c.kind === "availability");
  const stale = of((c) => c.kind === "decision" && c.text.startsWith("Out of date"));
  const answers_ = of((c) => c.kind === "decision" && !c.text.startsWith("Out of date"));
  const outcomes = of((c) => c.kind === "outcome");
  const amended = policy.some((c) => c.kind === "policy");
  box.className = `changes ${amended ? "amendment" : ""}`;

  const section = (title: string, name: IconName, lines: string[], className: string): HTMLElement | null => {
    if (!lines.length) return null;
    const part = el("div", "", `part ${className}`);
    const heading = el("h4");
    heading.append(icon(name), el("span", title));
    const body = el("div");
    body.append(...lines.map((line) => el("p", line)));
    part.append(heading, body);
    return part;
  };
  const terms = [...new Set(policy.map((c) => c.orgId))].flatMap((id) => {
    const was = compared?.before.contracts.find((c) => c.organisation.id === id);
    const is = compared?.after.contracts.find((c) => c.organisation.id === id);
    return was && is ? termChanges(was, is, label, money) : [];
  });
  const parts = [
    section("What changed", "rule", [...policy.map((c) => c.text), ...terms], "cause"),
    section("Approvals that no longer count", "stale", stale.map((c) => c.text), "stale"),
    section("Answers received", "approved", answers_.map((c) => c.text), "answers"),
    section("Ways affected", "depends", outcomes.map((c) => c.text), "outcome"),
  ].filter((p): p is HTMLElement => !!p);

  // Why a way that was open is shut again, and the smallest set that would reopen it.
  const lost = compared?.before.result.options.find((was) => was.status === "open" && result.options.some((o) => o.key === was.key && o.status !== "open"));
  const now = lost && result.options.find((o) => o.key === lost.key);
  if (now) {
    const part = el("div", "", "part remedy");
    const heading = el("h4");
    heading.append(icon("permission"), el("span", `Why “${optionName(now.wants)}” is blocked again, and what reopens it`));
    const body = el("div");
    part.append(heading, body);
    for (const item of now.conflict) {
      const rule = item.kind === "rule" ? allRules().find((r) => r.id === item.ruleId) : undefined;
      body.append(el("p", item.kind === "rule" ? `${orgName(rule?.owner ?? "")} rule now in the way: ${rule?.title}.` : `Missing again: ${label(item.fact)}.`));
    }
    const fix = now.repairs[0];
    if (fix) {
      const names = fix.permits.map((id) => allPermits().find((p) => p.id === id)).map((p) => `${p?.title} (${orgName(p?.authority ?? "")})`);
      body.append(el("p", `Smallest set that reopens it: ${names.join(", then ")}.`, "fix"));
      const show = el("button", "Show the way back");
      show.addEventListener("click", () => {
        selected = now.key;
        render();
        reveal("detail-section");
      });
      body.append(show);
    } else body.append(el("p", "No permission reopens it as things stand.", "fix"));
    parts.push(part);
  }
  const title = el("h3", amended ? "A policy changed, and your answer with it" : "Changed since the last check");
  box.replaceChildren(title, ...parts);
}

function renderVerdict(result: Result): void {
  const count = (status: Option["status"]): number => result.options.filter((o) => o.status === status).length;
  const headline = result.status === "feasible" ? "You can do this now." : result.status === "unknown" ? "Cannot say yet." : result.repairs.length ? "Not today. There is a way through." : "No permission would change this.";
  const banner = el("div", "", `banner ${result.status}`);
  banner.dataset["status"] = result.status;
  const title = el("h2");
  title.append(icon(result.status === "feasible" ? "open" : result.status === "unknown" ? "uncertain" : "needs_permission", 30), el("span", headline));
  banner.append(title);
  const best = result.repairs[0];
  if (result.status !== "feasible" && best) {
    banner.append(el("p", `Quickest: ${optionName(best.route)}, after ${plural(best.permits.length, "permission")} (${best.days} days, ${money(best.fee)}).`, "best"));
  }
  if (result.status === "unknown") banner.append(el("p", `${result.unknown.join(". ")}.`));
  const tally = el("ul", "", "tally");
  tally.setAttribute("aria-label", `The ${plural(result.options.length, "way")} to do it`);
  for (const status of ["open", "needs_permission", "depends", "uncertain", "unread", "closed"] as const) {
    if (!count(status)) continue;
    const item = el("li");
    item.append(mark(status, `${count(status)} ${STATUS_WORDS[status]}`, status));
    tally.append(item);
  }
  banner.append(tally);
  byId("verdict").replaceChildren(banner);

  const asked = result.questions.map((fact) => open().vocabulary.find((v) => v.id === fact)?.label ?? fact);
  byId("ask").hidden = !asked.length;
  byId("ask").textContent = asked.length ? `Keystone needs to know: ${asked.join("? ")}? Your answer changes what you would have to get approved. Until then, only paths that work either way are shown.` : "";

  renderChanges(result);
  byId("agent-note").hidden = !agentNote;
  byId("agent-note").textContent = agentNote ? `The agent's own summary (written by ${model}; nothing is decided by it): ${agentNote}` : "";
}

function cellSummary(option: Option): string {
  const best = option.repairs[0];
  if (option.status === "needs_permission" && best) return `${plural(best.permits.length, "approval")}, ${best.days} days, ${money(best.fee)}`;
  if (option.status === "unread") return `waiting on ${option.missing.map(orgName).join(", ")}`;
  if (option.status === "closed") {
    const rule = option.conflict.flatMap((c) => (c.kind === "rule" ? [allRules().find((r) => r.id === c.ruleId)] : [])).find((r) => r && !r.waivable && r.type === "forbid");
    return rule ? rule.title : "no permission helps";
  }
  if (option.status === "uncertain") return "hangs on a rule under review";
  if (option.status === "depends") return "answer the question above";
  return "nothing stands in the way";
}

/** Every way to do it, laid out on the scenario's two sets of choices. */
function renderOptions(result: Result): void {
  if (!result.options.some((o) => o.key === selected)) {
    const best = result.repairs[0]?.route.join("+");
    selected = result.options.find((o) => o.status === "open")?.key ?? best ?? result.options[0]?.key ?? "";
  }
  const rows = [...new Set(result.options.map((o) => rowOf(o.wants)))];
  const cols = (open().axes[1]?.facts ?? []).filter((c) => result.options.some((o) => columnOf(o.wants) === c));
  const grid = byId("options");
  grid.style.setProperty("--cols", String(cols.length));
  const nodes: HTMLElement[] = [el("span", "", "corner")];
  for (const column of cols) nodes.push(el("span", label(column), "col"));
  for (const row of rows) {
    nodes.push(el("span", row, "rowhead"));
    for (const column of cols) {
      const option = result.options.find((o) => rowOf(o.wants) === row && columnOf(o.wants) === column);
      if (!option) {
        nodes.push(el("span"));
        continue;
      }
      const cell = el("button", "", `option ${option.status}`);
      cell.dataset["option"] = option.key;
      cell.dataset["status"] = option.status;
      cell.setAttribute("aria-pressed", String(option.key === selected));
      cell.setAttribute("aria-label", `${optionName(option.wants)}: ${STATUS_WORDS[option.status]}, ${cellSummary(option)}`);
      cell.append(el("span", label(column), "where"), mark(option.status, STATUS_WORDS[option.status], option.status), el("small", cellSummary(option)));
      cell.addEventListener("click", () => {
        selected = option.key;
        render();
      });
      nodes.push(cell);
    }
  }
  grid.replaceChildren(...nodes);
}

function renderDetail(result: Result): void {
  const option = result.options.find((o) => o.key === selected);
  if (!option) return;
  byId("detail-title").textContent = optionName(option.wants);
  const context = {
    label,
    org: orgName,
    rule: (id: string) => allRules().find((r) => r.id === id),
    granted: new Set(allPermits().flatMap((p) => (p.status === "approved" && p.effect.kind === "grant" ? [p.effect.fact] : []))),
    grantFacts: new Set(option.route.needs.filter((f) => !open().vocabulary.some((v) => v.id === f))),
    narrow: narrow.matches,
    aboutYou: (fact: string) => open().vocabulary.some((v) => v.id === fact && v.kind === "circumstance"),
    onRule: openRule,
    permitsFor: (target: string) => allPermits().filter((p) => p.status !== "approved" && (p.effect.kind === "grant" ? p.effect.fact : p.effect.ruleId) === target),
  };
  byId("graph").replaceChildren(drawGraph(option, context));

  const why: HTMLElement[] = [];
  if (option.conflict.length) {
    why.push(el("h3", "Exactly what blocks this way"), el("p", option.conflict.length > 1 ? `All ${option.conflict.length} are in the way today. Dealing with only one is not enough.` : "One thing is in the way today.", "note"));
    const list = el("ul", "", "conflict");
    for (const item of option.conflict) {
      const li = el("li");
      const text = el("div");
      if (item.kind === "rule") {
        const rule = allRules().find((r) => r.id === item.ruleId) as Rule;
        li.append(icon("closed"));
        text.append(ruleLink(rule), el("small", `${orgName(rule.owner)} rule, ${ruleKind(rule)}`));
      } else {
        const need = option.route.derivations.find((d) => d.fact === item.fact);
        const rule = need && allRules().find((r) => r.id === need.because);
        li.append(icon("needs_permission"));
        text.append(el("span", `Not granted yet: ${label(item.fact)}`), el("small", rule ? `required by ${orgName(rule.owner)}` : ""));
      }
      li.append(text);
      list.append(li);
    }
    why.push(list);
  }
  byId("conflict").replaceChildren(...why);

  const paths = option.repairs.map((repair, i) => repairCard(repair, i, option.repairs));
  const none =
    option.status === "open" ? "Nothing to ask for." : option.status === "closed" ? "No permission opens this: a rule with no exception stands in the way." : option.status === "needs_permission" ? "" : `${STATUS_WORDS[option.status]}: no path is offered until it can be verified.`;
  const nodes: HTMLElement[] = paths.length ? paths.slice(0, 2) : [el("p", none, "empty")];
  if (paths.length > 2) {
    const rest = el("details", "", "other-paths");
    rest.append(el("summary", `${plural(paths.length - 2, "other way")} through`), ...paths.slice(2));
    nodes.push(rest);
  }
  byId("repairs").replaceChildren(...nodes);
  byId("ways-heading").hidden = !paths.length;
}

/** One smallest set of approvals, drawn on a shared scale of days: what waits for what. */
function repairCard(repair: Repair, index: number, all: Repair[]): HTMLElement {
  const permits = repair.permits.map((id) => allPermits().find((p) => p.id === id) as Permit);
  const card = el("article", "", "card path");
  card.dataset["repair"] = repair.permits.join(" ");
  const best = [
    all.length > 1 && repair.days === Math.min(...all.map((r) => r.days)) ? "quickest" : "",
    all.length > 1 && repair.fee === Math.min(...all.map((r) => r.fee)) ? "cheapest" : "",
  ].filter(Boolean);
  const head = el("header");
  head.append(el("h4", `Way ${index + 1}: ${plural(repair.permits.length, "approval")}${best.length ? `, the ${best.join(" and ")}` : ""}`), el("p", `About ${repair.days} days and ${money(repair.fee)} in stated fees`, "total"));
  card.append(head);

  const ends = new Map<string, number>();
  const finish = (id: string): number => {
    const known = ends.get(id);
    if (known !== undefined) return known;
    const own = permits.find((p) => p.id === id)?.days ?? 0;
    const end = own + Math.max(0, ...(repair.after[id] ?? []).map(finish));
    ends.set(id, end);
    return end;
  };
  const span = Math.max(1, repair.days);
  const steps = el("ol", "", "steps");
  for (const stepItem of repair.steps) {
    if (stepItem.kind === "permit") {
      const permit = permits.find((p) => p.id === stepItem.permitId) as Permit;
      const after = (repair.after[permit.id] ?? []).map((id) => permits.find((p) => p.id === id)?.title);
      const item = el("li", "", `approval ${permit.status}`);
      const what = el("div", "", "what");
      what.append(el("strong", permit.title), el("small", `${orgName(permit.authority)} approves. ${permit.days} days, ${money(permit.fee)}${after.length ? `, only after “${after.join("” and “")}”` : ""}`));
      const track = el("div", "", "track");
      track.setAttribute("aria-hidden", "true");
      const bar = el("span");
      bar.style.left = `${(100 * (finish(permit.id) - permit.days)) / span}%`;
      bar.style.width = `${Math.max(2, (100 * permit.days) / span)}%`;
      track.append(bar);
      const row = el("div", "", "act");
      if (permit.status === "pending") {
        row.append(mark("pending", `waiting for ${orgName(permit.authority)}`, "pending"), link("Open their console", `${originOf(permit.authority)}/`));
      } else if (permit.status === "approved") row.append(mark("approved", "approved", "approved"));
      else {
        if (permit.status === "stale") row.append(mark("stale", "earlier approval is out of date", "stale"));
        const button = el("button", `Ask ${orgName(permit.authority)}`);
        button.dataset["permit"] = permit.id;
        button.disabled = busy;
        button.title = permit.description;
        button.addEventListener("click", () => void request(permit.id));
        row.append(button);
      }
      item.append(what, track, row);
      steps.append(item);
    } else if (stepItem.kind === "obtain") {
      const rule = allRules().find((r) => r.id === stepItem.because) as Rule;
      steps.append(el("li", `You get: ${label(stepItem.fact)} (because ${orgName(rule.owner)} requires it)`, "obtain"));
    } else steps.append(el("li", `Then you can: ${label(stepItem.fact)}`, "do"));
  }
  const scale = el("div", "", "scale");
  scale.setAttribute("aria-hidden", "true");
  scale.append(el("span", "today"), el("span", `day ${repair.days}`));
  card.append(scale, steps);
  return card;
}

function renderImpact(result: Result): void {
  const rows = result.impact.filter((i) => i.opens || i.revives || i.shortens).slice(0, 5);
  byId("impact-section").hidden = !rows.length;
  byId("impact").replaceChildren(
    ...rows.map((impact) => {
      const rule = allRules().find((r) => r.id === impact.ruleId) as Rule;
      const item = el("li");
      const gains = [
        impact.opens ? `open ${impact.opens} of them outright` : "",
        impact.revives ? `make ${impact.revives} closed or uncertain one${impact.revives === 1 ? "" : "s"} possible` : "",
        impact.shortens ? `shorten ${plural(impact.shortens, "path")}` : "",
      ].filter(Boolean);
      item.append(ruleLink(rule, `${orgName(rule.owner)}: ${rule.title}`), el("small", `In the way of ${impact.blocks} of ${result.options.length} ways. Lifting just this rule would ${gains.join(", ")}${rule.waivable ? "" : ", though no exception exists today"}.`));
      return item;
    }),
  );
}

const knownFacts = (): Fact[] => [...open().vocabulary.map(({ id, label }) => ({ id, label })), ...published().flatMap((c) => c.facts)];

function renderOwnRules(): void {
  byId("own-section").hidden = !published().length;
  byId("own-rules").replaceChildren(
    ...ownRules.map((rule) => {
      const card = el("article", "", "card");
      const remove = el("button", "Remove", "quiet");
      remove.addEventListener("click", () => {
        ownRules = ownRules.filter((r) => r !== rule);
        render();
      });
      card.append(el("h3", "Your rule"), el("p", `\u201c${rule.description}\u201d`), el("p", describeRule(rule, knownFacts()), "meta"), remove);
      return card;
    }),
  );
}

function render(): void {
  byId("home").hidden = !!scenario;
  byId("app").dataset["view"] = scenario ? "scenario" : "home";
  for (const id of ["goal-section", "field", "log-section"]) byId(id).hidden = !scenario;
  if (!scenario) return;
  // What is on screen: the question, the search for an answer, or the answer.
  byId("app").dataset["phase"] = investigated ? "done" : busy ? "investigating" : "idle";
  renderGoals();
  renderOwnRules();
  const result = current();
  renderField(result);
  const answered = investigated && readings.size > 0;
  for (const id of ["verdict-section", "detail-section", "impact-section"]) byId(id).hidden = !answered;
  if (!answered) return;
  renderVerdict(result);
  renderOptions(result);
  renderDetail(result);
  renderImpact(result);
  const more = plan(contracts()).next;
  byId("more").hidden = !more.length || busy;
  byId("more").textContent = more.length ? `This goal or answer also involves ${more.map(orgName).join(", ")}. Press “Check again” to read them.` : "";
}

// ---------------------------------------------------------------- sentences

async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const answer = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(answer.error ?? `HTTP ${response.status}`);
  return answer;
}

/** How a reading is put to the person: the scenario's own lines, then what was left open. */
function readingLines(from: Scenario, reading: GoalReading, named: (fact: string) => string): HTMLElement[] {
  return [...from.describeReading(reading, named).map((line) => el("p", line)), ...reading.asks.map((ask) => el("p", ask, "note")), el("p", reading.note, "meta")];
}

function coverList(title: string, lines: string[], name: IconName, className: string): HTMLElement {
  const part = el("div", "", `cover ${className}`);
  const list = el("ul");
  for (const line of lines) {
    const item = el("li");
    item.append(icon(name), el("span", line));
    list.append(item);
  }
  part.append(el("h4", title), list);
  return part;
}

/** Shows how a sentence about the goal was read. Nothing changes until the button. */
async function readGoalSentence(): Promise<void> {
  const text = byId<HTMLInputElement>("goal-text").value.trim();
  if (!text) return;
  const here = open();
  const box = byId("goal-reading");
  box.replaceChildren(el("p", "Reading your sentence\u2026", "note"));
  try {
    const found = await post<Checked>("api/goal", { text, scenario: here.id });
    if (scenario !== here) return;
    if (found.outcome === "unsupported") {
      box.replaceChildren(el("p", found.reason, "notice"));
      return;
    }
    if (found.outcome === "clarify") {
      box.replaceChildren(...found.questions.map((question) => el("p", question, "notice")));
      return;
    }
    const { reading } = found;
    const card = el("article", "", "card");
    card.dataset["engine"] = reading.engine;
    card.append(el("h3", "This is what was understood"), ...readingLines(here, reading, label));
    if (found.outcome === "partial") card.append(coverList("Not covered", found.cannot, "closed", "cannot"));
    const use = el("button", "Use this goal", "primary");
    use.addEventListener("click", () => {
      answers = { ...reading.answers };
      own = { request: { text, choices: here.choicesOf(reading) }, partial: found.outcome === "partial" };
      box.replaceChildren();
      setGoal(found.goal);
    });
    card.append(use);
    box.replaceChildren(card);
  } catch (error) {
    box.replaceChildren(el("p", `Could not read the sentence: ${(error as Error).message}`, "notice"));
  }
}

// ---------------------------------------------------------------- the front page

/** The server's answer about a typed goal. */
type Checked =
  | { outcome: Extract<Outcome, "unsupported">; reason: string }
  | { outcome: Extract<Outcome, "clarify">; questions: string[] }
  | { outcome: Extract<Outcome, "supported" | "partial">; scenario: string; can: string[]; cannot: string[]; reading: GoalReading; goal: Goal };

/** Only the answer to the latest question is shown. */
let asking = 0;

/** Says whether a typed goal can be investigated at all. No organisation is contacted and nothing is solved. */
async function showCoverage(text: string): Promise<void> {
  const box = byId("coverage");
  const turn = ++asking;
  if (!text) return box.replaceChildren();
  let found: Checked;
  try {
    found = await post<Checked>("api/goal", { text });
  } catch (error) {
    if (turn === asking) box.replaceChildren(el("p", `Could not check this goal: ${(error as Error).message}`, "notice"));
    return;
  }
  if (turn !== asking) return;
  const card = el("article", "", `verdict-card ${found.outcome}`);
  card.dataset["coverage"] = found.outcome;
  const how = "Matched by fixed word patterns, not AI. No organisation has been contacted.";
  if (found.outcome === "unsupported") {
    card.append(el("h2", "Keystone cannot check this one."), el("p", found.reason.replace(" Nothing was contacted.", "")), el("p", how, "meta"));
    box.replaceChildren(card);
    return;
  }
  if (found.outcome === "clarify") {
    card.append(el("h2", "Which do you mean?"), ...found.questions.map((question) => el("p", question)), el("p", how, "meta"));
    box.replaceChildren(card);
    return;
  }
  const { reading, outcome } = found;
  const match = findScenario(found.scenario) as Scenario;
  const named = (fact: string): string => match.vocabulary.find((v) => v.id === fact)?.label ?? fact;
  const understood = el("div", "", "understood");
  understood.append(el("h4", "How your goal was read"), ...readingLines(match, reading, named));
  const columns = el("div", "", "columns");
  columns.append(coverList("Keystone can investigate", found.can, "open", "can"), coverList("It cannot tell you", found.cannot, "closed", "cannot"));
  const confirm = el("button", outcome === "supported" ? "Yes, that is my goal" : "Investigate only the covered part", "primary");
  const picked = found.goal;
  confirm.addEventListener("click", () => {
    own = { request: { text, choices: match.choicesOf(reading) }, partial: outcome === "partial" };
    openScenario(match, { goal: picked, answers: { ...reading.answers } });
    byId<HTMLInputElement>("goal-text").value = text;
  });
  card.append(
    el("h2", outcome === "supported" ? "Keystone can check this in a demonstration." : "Keystone can check only part of this."),
    el("p", `Closest match: ${match.name}.`),
    columns,
    understood,
    confirm,
  );
  box.replaceChildren(card);
}

/** Puts one scenario on screen. Its words, goals, questions and organisations replace any other. */
function openScenario(next: Scenario, preset?: { goal: Goal; answers: Record<string, boolean> }): void {
  gateway.withdraw();
  scenario = next;
  organisations = allOrganisations.filter((o) => next.organisations.some((entry) => entry.id === o.id));
  goal = preset?.goal ?? (next.goals[0] as Goal);
  answers = preset?.answers ?? { ...next.defaultAnswers };
  byId("scenario-name").textContent = next.name;
  byId("scenario-prompt").textContent = next.prompt;
  byId<HTMLInputElement>("goal-text").placeholder = next.goalPlaceholder;
  byId<HTMLTextAreaElement>("rule-text").placeholder = next.ruleExample;
  byId("place").textContent = next.place;
  byId("leave").hidden = false;
  if (new URLSearchParams(location.search).get("scenario") !== next.id) history.pushState(null, "", `?scenario=${next.id}`);
  render();
  scrollTo(0, 0);
}

function renderDemonstrations(): void {
  byId("demos").replaceChildren(
    ...SCENARIOS.map((demo, i) => {
      const item = el("li");
      item.dataset["scenario"] = demo.id;
      const words = el("div");
      words.append(el("h3", demo.name), el("p", demo.blurb));
      const look = el("button", "Open");
      look.addEventListener("click", () => openScenario(demo));
      const run = el("button", "Open and investigate");
      // For the OAW conformance check: one press that runs the published network.
      if (i === 0) run.dataset["agentCheck"] = "start";
      run.addEventListener("click", () => {
        openScenario(demo);
        void work("Keystone's agents are investigating\u2026", investigate);
      });
      const acts = el("div", "", "acts");
      acts.append(look, run);
      item.append(words, acts);
      return item;
    }),
  );
}

/** Shows a rule reading next to the sentence it came from. Only the button adds it. */
function showProposal(reading: Interpretation): void {
  const card = el("article", "", `card proposal ${reading.status}`);
  card.dataset["status"] = reading.status;
  card.append(
    el("h3", reading.status === "proposed" ? "Proposed reading (not applied yet)" : reading.status === "ambiguous" ? "Too ambiguous to add" : "Cannot be represented"),
    el("blockquote", reading.source),
  );
  if (reading.status === "proposed") card.append(el("p", `As the solver would read it: ${describeRule(reading.rule, knownFacts())}`));
  card.append(el("p", reading.explanation), el("p", reading.note, "meta"));
  const row = el("div", "", "row");
  const dismiss = el("button", "Discard", "quiet");
  dismiss.addEventListener("click", () => byId("proposal").replaceChildren());
  if (reading.status === "proposed") {
    const confirm = el("button", "Confirm and add this rule", "primary");
    confirm.addEventListener("click", () => {
      const id = `${OWN}.rule-${++ownCount}`;
      ownRules.push({
        id, owner: OWN, authority: OWN, title: `Your rule ${ownCount}`, description: reading.source,
        ...reading.rule, waivable: false, certainty: "settled", status: "active",
        source: { document: "Typed by you", section: reading.engine === "model" ? "read by a model, confirmed by you" : "read by word patterns, confirmed by you" },
      });
      byId("proposal").replaceChildren();
      byId<HTMLTextAreaElement>("rule-text").value = "";
      render();
    });
    row.append(confirm);
  }
  row.append(dismiss);
  card.append(row);
  byId("proposal").replaceChildren(card);
}

async function suggest(): Promise<void> {
  const text = byId<HTMLTextAreaElement>("rule-text").value.trim();
  if (!text) return;
  const button = byId<HTMLButtonElement>("interpret");
  button.disabled = true;
  byId("proposal").replaceChildren(el("p", "Reading your sentence\u2026", "note"));
  try {
    showProposal(await post<Interpretation>("api/interpret", { text, facts: knownFacts(), scenario: open().id }));
  } catch (error) {
    byId("proposal").replaceChildren(el("p", `Could not read the sentence: ${(error as Error).message}`, "notice"));
  } finally {
    button.disabled = false;
  }
}

byId("read").addEventListener("click", () => void work("Keystone's agents are investigating…", investigate));
byId("goal-form").addEventListener("submit", (event) => {
  event.preventDefault();
  void readGoalSentence();
});
byId("interpret").addEventListener("click", () => void suggest());
byId("open-form").addEventListener("submit", (event) => {
  event.preventDefault();
  void showCoverage(byId<HTMLInputElement>("open-text").value.trim());
});
// A result belongs to the words that were checked, not to what is typed afterwards.
byId("open-text").addEventListener("input", () => {
  asking++;
  byId("coverage").replaceChildren();
});
for (const example of document.querySelectorAll<HTMLButtonElement>("#examples button")) {
  example.addEventListener("click", () => {
    const input = byId<HTMLInputElement>("open-text");
    input.value = example.textContent ?? "";
    void showCoverage(input.value);
  });
}
// Back and forward between the front page and a scenario start the page afresh.
addEventListener("popstate", () => location.reload());
narrow.addEventListener("change", () => render());
gateway.onStage = (id, stage) => {
  stages.set(id, stage);
  if (scenario) renderField();
};
void fetch("api/config")
  .then((r) => r.json() as Promise<{ model: string | null }>)
  .then((config) => {
    model = config.model;
    byId("mode").textContent = model
      ? `Agents run on ${model}. It chooses whom to contact and reads sentences; code alone decides what is possible.`
      : "No AI model is configured: a scripted router stands in for it. The agents, your consent and the cross-site reads are real, and code decides what is possible.";
  });
allOrganisations = await gateway.organisations();
renderDemonstrations();
const wanted = findScenario(new URLSearchParams(location.search).get("scenario"));
if (wanted) openScenario(wanted);
else render();
