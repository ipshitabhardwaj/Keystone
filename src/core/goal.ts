/**
 * What was understood from a sentence about a goal, for the person to confirm. A scenario
 * adds its own fields. A model or word patterns may propose a reading; the scenario's
 * check decides what survives. Neither has any part in deciding whether it is possible.
 */
export interface GoalReading {
  source: string;
  engine: "model" | "pattern";
  answers: Record<string, boolean>;
  /** Questions back to the person about what the sentence left open. */
  asks: string[];
  note: string;
}

export const MAX_GOAL = 400;
