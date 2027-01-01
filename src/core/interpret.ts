/**
 * Turns one sentence into a proposed rule, or says why it cannot. Nothing here decides
 * feasibility, and no proposal reaches the solver until the visitor confirms it.
 *
 * Two proposers exist: a model (server side) and the word patterns below. Both outputs
 * pass the same checks, which only ever make a result more cautious.
 */
import type { VocabularyFact } from "./contract.js";

export const MAX_TEXT = 400;
export type Fact = Pick<VocabularyFact, "id" | "label">;

export interface Proposal {
  type: "forbid" | "require";
  when: string[];
  then: string[];
}

export type Interpretation = { source: string; engine: "model" | "pattern"; note: string } & (
  | { status: "proposed"; rule: Proposal; explanation: string }
  | { status: "ambiguous" | "unsupported"; explanation: string }
);

const CONDITIONS: [RegExp, string][] = [
  [/\b(unless|except|excluding|other than)\b/i, "It has an exception (\u201cunless\u201d or \u201cexcept\u201d), which this format cannot hold."],
  [/\b(may be|might|should|usually|generally|typically|sometimes|reasonable|discretion|preferably|recommended|where possible)\b/i, "It is worded as discretion or advice, not as a fixed rule."],
  [/\b(either|or)\b/i, "It offers alternatives (\u201cor\u201d). Enter each rule as its own sentence."],
  [/\d|\b(one|two|three|four|five|ten|dozen|week|weekly|month|monthly|day|daily|weekend|more than|less than|at least|at most|until|before|after|between|during)\b/i, "It depends on a quantity or a time, which this format cannot hold."],
];

const oneSentence = (text: string): boolean => text.trim().replace(/[.!]+$/, "").split(/[.!?;]\s+/).length === 1;

/** Reasons to refuse that apply whoever proposes the reading. */
function caution(text: string): string {
  if (!text.trim()) return "Type a rule first.";
  if (text.length > MAX_TEXT) return `Keep the rule under ${MAX_TEXT} characters.`;
  if (!oneSentence(text)) return "Enter one sentence, holding one rule, at a time.";
  return CONDITIONS.find(([pattern]) => pattern.test(text))?.[1] ?? "";
}

export function describeRule(rule: Proposal, facts: Fact[]): string {
  const names = (ids: string[]): string => ids.map((id) => facts.find((f) => f.id === id)?.label ?? id).join(" and ");
  return rule.type === "forbid" ? `Never: ${names(rule.when)}` : `If ${names(rule.when)}, then ${names(rule.then)}`;
}

/** Checks a proposal from either proposer against the known facts and the source sentence. */
export function checkProposal(raw: unknown, source: string, facts: Fact[], engine: "model" | "pattern", note = ""): Interpretation {
  const base = { source, engine, note };
  const refuse = (status: "ambiguous" | "unsupported", explanation: string): Interpretation => ({ ...base, status, explanation });
  const reason = caution(source);
  if (reason) return refuse("ambiguous", reason);
  if (typeof raw !== "object" || raw === null) return refuse("unsupported", "No usable reading was produced.");
  const answer = raw as Record<string, unknown>;
  const said = typeof answer["explanation"] === "string" ? answer["explanation"].slice(0, 400) : "";
  if (answer["status"] === "ambiguous" || answer["status"] === "unsupported") return refuse(answer["status"], said || "This rule cannot be represented.");
  if (answer["status"] !== "proposed") return refuse("unsupported", "No usable reading was produced.");
  const known = new Set(facts.map((f) => f.id));
  const list = (value: unknown): string[] | null =>
    Array.isArray(value) && value.length <= 4 && value.every((v) => typeof v === "string" && known.has(v)) ? [...new Set(value as string[])] : null;
  const type = answer["type"];
  const when = list(answer["when"]);
  const then = list(answer["then"] ?? []);
  if ((type !== "forbid" && type !== "require") || !when || !then) return refuse("unsupported", "The reading used something that is not a known fact, so it was discarded.");
  if (!when.length || (type === "forbid") !== (then.length === 0) || then.some((f) => when.includes(f))) {
    return refuse("unsupported", "The reading was not a well-formed rule, so it was discarded.");
  }
  const rule: Proposal = { type, when, then };
  return { ...base, status: "proposed", rule, explanation: said || `Read as: ${describeRule(rule, facts)}.` };
}

/** How one scenario's organisations word things. */
export interface Lexicon {
  /** Phrases for each fact. Longer, more specific phrases come first. */
  words: Record<string, RegExp>;
  /** Fact ids for things a person does, which a single rule can forbid outright. */
  activity: RegExp;
  /** Further words that carry no condition in this subject. */
  filler: string[];
}

const FORBID = /\b(may not|must not|cannot|can['\u2019]t|shall not|not allowed|not permitted|prohibited|forbidden|banned)\b|^\s*no\b/i;
const REQUIRE = /\b(requires?|needs?|must (have|hold|carry|obtain))\b/i;

/** Words that carry no condition. Anything else left over might narrow the rule. */
const FILLER = (
  "a an the is are be being been of to from at by in on for with and all any every " +
  "you your we they it allowed permitted valid have has its their first"
).split(" ");

export function patternInterpret(text: string, facts: Fact[], lexicon: Lexicon): Interpretation {
  const source = text.trim();
  const filler = new Set([...FILLER, ...lexicon.filler]);
  const refuse = (status: "ambiguous" | "unsupported", explanation: string): Interpretation => checkProposal({ status, explanation }, source, facts, "pattern");
  const unless = caution(source);
  if (unless) return refuse("ambiguous", unless);

  const without = /\bwithout\b/i.exec(source);
  const forbids = FORBID.test(source);
  const requires = REQUIRE.test(source);
  if (forbids && requires) return refuse("ambiguous", "It both forbids and requires something.");
  if (requires && /\b(not|no|never)\b/i.test(source)) return refuse("ambiguous", "It negates a requirement, which could be read two ways.");
  if (without && !forbids) return refuse("ambiguous", "\u201cWithout\u201d is only understood in a prohibition.");
  if (!forbids && !requires) return refuse("unsupported", "No clear \u201cmay not\u201d or \u201crequires\u201d was found.");

  let rest = source;
  const found: { id: string; at: number }[] = [];
  // Longer, more specific phrases are taken first so "landlord's consent" is not split up.
  for (const id of Object.keys(lexicon.words)) {
    if (!facts.some((f) => f.id === id)) continue;
    rest = rest.replace(lexicon.words[id] as RegExp, (match: string, ...groups: unknown[]) => {
      found.push({ id, at: groups.at(-2) as number });
      return " ".repeat(match.length);
    });
  }
  const left = rest
    .replace(new RegExp(FORBID, "gi"), " ")
    .replace(new RegExp(REQUIRE, "gi"), " ")
    .replace(/\bwithout\b/gi, " ")
    .toLowerCase()
    .match(/[a-z]+/g)
    ?.filter((word) => !filler.has(word));
  if (left?.length) return refuse("ambiguous", `These words are not understood and could limit the rule: ${[...new Set(left)].join(", ")}.`);

  const cue = without ? without.index : requires ? (REQUIRE.exec(source) as RegExpExecArray).index : -1;
  const ids = (list: { id: string }[]): string[] => [...new Set(list.map((f) => f.id))];
  const make = (type: "forbid" | "require", when: string[], then: string[]): Interpretation => checkProposal({ status: "proposed", type, when, then }, source, facts, "pattern");
  if (cue >= 0) {
    const when = ids(found.filter((f) => f.at < cue));
    const then = ids(found.filter((f) => f.at > cue));
    if (when.length !== 1 || !then.length) return refuse("unsupported", "It is not clear what requires what, in terms of the known facts.");
    return make("require", when, then);
  }
  const what = ids(found);
  if (what.length === 1 && lexicon.activity.test(what[0] as string)) return make("forbid", what, []);
  if (what.length > 1 && /\b(both|together)\b/i.test(source)) return make("forbid", what, []);
  return refuse(what.length ? "ambiguous" : "unsupported", what.length ? "It names several things. Enter one prohibition per sentence." : "It is about something outside the known facts.");
}
