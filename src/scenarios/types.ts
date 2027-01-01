/**
 * What a scenario gives the engine. Everything about a particular town, trade or subject
 * lives in a scenario; the solver, planner, gateway and page work only from this shape.
 *
 * This part is public and runs in the browser. The organisations' rules are not here:
 * each organisation's server publishes its own, and Keystone reads them across origins.
 */
import type { Goal, VocabularyFact } from "../core/contract.js";
import type { DirectoryEntry } from "../core/directory.js";
import type { GoalReading } from "../core/goal.js";
import type { Lexicon } from "../core/interpret.js";

export interface OrganisationEntry extends DirectoryEntry {
  /** Port the simulated site uses on a developer's machine. */
  port: number;
}

/** Words that decide whether a typed goal is one this scenario has policies for. */
export interface Coverage {
  /** What the organisations' rules are actually about. */
  subject: RegExp;
  /** Something being done with the subject that the rules govern. */
  trade: RegExp;
  /** Said when the goal names the subject but does something else with it. */
  otherwise: string;
  /** Close enough that part of the goal may be covered. */
  related: RegExp;
  /** Inside the open scenario, words that imply its subject without naming it. */
  implied: RegExp;
  /** What can be investigated, in plain words. */
  can: string[];
  /** Said with every match: the limits that always apply. */
  limits: string[];
  /** Said when the words are found in the goal. */
  cannot: [RegExp, string][];
}

/** What a sentence says outright. Anything it leaves open is absent, not guessed. */
export interface Stated {
  /** For each axis, in order: the facts asked for and the facts ruled out. */
  axes: { wanted: string[]; refused: string[] }[];
  answers: Record<string, boolean>;
  /** Places where the sentence disagrees with itself, as questions back to the person. */
  contradictions: string[];
}

export interface Scenario {
  id: string;
  name: string;
  /** One or two sentences for the list of demonstrations. */
  blurb: string;
  /** Where the organisations are, shown once the scenario is open. */
  place: string;
  /** Asked above the scenario's preset goals. */
  prompt: string;
  goalPlaceholder: string;
  ruleExample: string;
  currency: string;
  laterQuestions: string;
  organisations: readonly OrganisationEntry[];
  vocabulary: VocabularyFact[];
  goals: readonly Goal[];
  defaultAnswers: Readonly<Record<string, boolean>>;
  /** The choices an option is made of: rows first, then columns. */
  axes: readonly { facts: readonly string[]; short?: Readonly<Record<string, string>> }[];
  coverage: Coverage;
  lexicon: Lexicon;
  /** Why a permit is being asked for, sent to its owner. */
  requestPurpose: string;
  /** Instructions for a model that reads a typed goal. It may only propose. */
  goalInstructions: string;
  readGoal(text: string): GoalReading;
  stated(text: string): Stated;
  checkReading(raw: unknown, source: string, engine: "model" | "pattern", note: string): GoalReading;
  /** A reading's choices, one list for each of the axes. */
  choicesOf(reading: GoalReading): string[][];
  /** The goal those choices describe. Called only with non-empty lists of the axes' facts. */
  goalFromChoices(choices: string[][]): Goal;
  /** The reading in plain lines, for the person to confirm. */
  describeReading(reading: GoalReading, label: (fact: string) => string): string[];
}
