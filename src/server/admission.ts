/**
 * The server's answer to "may this be investigated?". Everything is checked against the
 * registered scenarios. Nothing the page says about coverage is read: unknown fields are
 * refused, coverage is worked out here, and the goal is built here.
 *
 * It is pure: it contacts nobody and stores nothing.
 */
import type { Admission, Outcome } from "../core/admission.js";
import { MAX_GOAL } from "../core/goal.js";
import { findScenario, SCENARIOS, type Scenario } from "../scenarios/index.js";
import { assessGoal } from "./coverage.js";
import { conflicts } from "./integrity.js";

export type Decision =
  | { status: 200; body: Admission }
  | { status: 400 | 409 | 422; body: { error: string; outcome?: Outcome; cannot?: string[]; questions?: string[] } };

export const INVESTIGATION_FIELDS = ["scenario", "goal", "answers", "acceptPartial"];

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const only = (value: Record<string, unknown>, keys: string[]): boolean => Object.keys(value).length === keys.length && keys.every((k) => k in value);
const refuse = (error: string): Decision => ({ status: 400, body: { error } });

/** One non-empty list for each of the scenario's axes, holding only that axis's facts. */
function validChoices(choices: unknown, scenario: Scenario): choices is string[][] {
  return (
    Array.isArray(choices) &&
    choices.length === scenario.axes.length &&
    scenario.axes.every((axis, i) => {
      const picked: unknown = choices[i];
      return Array.isArray(picked) && picked.length > 0 && new Set(picked).size === picked.length && picked.every((f) => axis.facts.includes(f as string));
    })
  );
}

export function admit(body: Record<string, unknown>): Decision {
  const scenario = findScenario(body["scenario"]);
  if (!scenario) return refuse("unknown or missing scenario");

  const given = body["answers"] === undefined ? {} : body["answers"];
  const circumstances = new Set(scenario.vocabulary.filter((v) => v.kind === "circumstance").map((v) => v.id));
  if (!isRecord(given) || !Object.entries(given).every(([fact, value]) => circumstances.has(fact) && typeof value === "boolean")) {
    return refuse("answers must be true or false, for this scenario's questions only");
  }
  const answers = given as Record<string, boolean>;
  const acceptPartial = body["acceptPartial"] === undefined ? false : body["acceptPartial"];
  if (typeof acceptPartial !== "boolean") return refuse("acceptPartial must be true or false");

  const goal = body["goal"];
  if (!isRecord(goal)) return refuse("a goal is required");
  if (only(goal, ["preset"])) {
    const preset = scenario.goals.find((g) => g.id === goal["preset"]);
    if (!preset) return refuse("that goal is not one of this scenario's goals");
    return { status: 200, body: { outcome: "supported", scenario: scenario.id, goal: preset, answers, cannot: [] } };
  }
  if (!only(goal, ["text", "choices"])) return refuse("a goal is either a preset, or a text with its choices");
  const { text, choices } = goal;
  if (typeof text !== "string" || !text.trim() || text.length > MAX_GOAL) return refuse(`the goal's text must be 1-${MAX_GOAL} characters`);
  if (!validChoices(choices, scenario)) return refuse("the goal's choices are missing or not this scenario's");

  const found = assessGoal(text.trim(), SCENARIOS, scenario);
  if (found.level === "unsupported") return { status: 422, body: { outcome: "unsupported", error: found.reason } };
  const questions = conflicts(scenario, text, choices, answers);
  if (questions.length) return { status: 409, body: { outcome: "clarify", questions, error: questions.join(" ") } };
  if (found.level === "partial" && !acceptPartial) {
    return { status: 409, body: { outcome: "partial", cannot: found.cannot, error: "Only part of this goal can be investigated. Confirm that before it starts." } };
  }
  return { status: 200, body: { outcome: found.level, scenario: scenario.id, goal: scenario.goalFromChoices(choices), answers, cannot: found.level === "partial" ? found.cannot : [] } };
}
