/**
 * Holds what a person wrote against what is about to be solved. Where the two disagree,
 * the answer is a question: neither side is rewritten to fit the other.
 */
import type { Scenario } from "../scenarios/index.js";

export function conflicts(scenario: Scenario, text: string, choices: string[][], answers: Record<string, boolean>): string[] {
  const stated = scenario.stated(text);
  const label = (fact: string): string => `\u201c${scenario.vocabulary.find((v) => v.id === fact)?.label ?? fact}\u201d`;
  const names = (facts: string[]): string => facts.map(label).join(" and ");
  const questions = [...stated.contradictions];
  stated.axes.forEach(({ wanted, refused }, i) => {
    const picked = choices[i] ?? [];
    const ruledOut = picked.filter((f) => refused.includes(f) && !wanted.includes(f));
    if (ruledOut.length) questions.push(`Your sentence rules out ${names(ruledOut)}, but it is selected. Which do you mean?`);
    else if (wanted.length && (picked.length !== wanted.length || !wanted.every((f) => picked.includes(f)))) {
      questions.push(`Your sentence names ${names(wanted)}, but the goal selected is ${names(picked)}. Which do you mean?`);
    }
  });
  for (const [fact, value] of Object.entries(answers)) {
    const said = stated.answers[fact];
    if (said !== undefined && said !== value) {
      questions.push(`Your sentence says ${label(fact)} is ${said ? "true" : "not true"}, but your answer says ${value ? "yes" : "no"}. Which is right?`);
    }
  }
  return questions;
}
