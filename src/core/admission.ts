/** What the page sends to ask to investigate, and what the server answers. */
import type { Goal } from "./contract.js";

/** A scenario's preset goal by id, or a typed sentence with the choices confirmed for it. */
export type GoalRequest = { preset: string } | { text: string; choices: string[][] };

export interface InvestigationRequest {
  scenario: string;
  goal: GoalRequest;
  answers: Record<string, boolean>;
  /** The person was shown what is not covered and went on. It cannot lift "unsupported". */
  acceptPartial: boolean;
}

/** "clarify": what was written and what was selected disagree, so nothing starts. */
export type Outcome = "supported" | "partial" | "unsupported" | "clarify";

/** A cleared investigation. The goal is built by the server from the scenario's definitions. */
export interface Admission {
  outcome: "supported" | "partial";
  scenario: string;
  goal: Goal;
  answers: Record<string, boolean>;
  cannot: string[];
}
