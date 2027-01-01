/**
 * Decides, on the server, whether there are policies to investigate a typed goal at all.
 * It is word matching against each scenario's own description, not AI. The browser does
 * not carry this code and is never asked what the answer is.
 */
import type { Coverage, Scenario } from "../scenarios/types.js";

export type Assessment =
  | { level: "supported" | "partial"; scenario: Scenario; can: string[]; cannot: string[] }
  | { level: "unsupported"; reason: string };

/** A clause that says "not" is not read as a wish. */
const wanted = (text: string): string =>
  text.replace(/\bcan't wait\b|\bnot (only|just|sure)\b/gi, " ").split(/[,.;]|\bbut\b/i).filter((clause) => !/\b(not|no|never|don't|won't|can't)\b/i.test(clause)).join(" ; ");

const NOT_PLACES = /^(January|February|March|April|May|June|July|August|September|October|November|December|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|The|My|Our|A|An)$/;

/** A named town or country other than the scenario's own. */
function otherPlace(text: string, scenario: Scenario): string {
  for (const match of text.matchAll(/\b(?:in|to|across|from)\s+([A-Z][a-z]+(?:\s[A-Z][a-z]+)?)/g)) {
    const place = match[1] as string;
    if (!NOT_PLACES.test(place.split(" ")[0] as string) && !scenario.place.includes(place)) return place;
  }
  return "";
}

function assess(text: string, scenario: Scenario, opened: boolean): { level: "supported" | "partial"; cannot: string[] } | null {
  const rules: Coverage = scenario.coverage;
  const goal = wanted(text);
  const subject = rules.subject.test(goal);
  const trade = rules.trade.test(goal);
  // Inside an open scenario the subject may be implied; from outside it may not.
  if (!subject && !rules.related.test(goal) && !(opened && rules.implied.test(goal))) return null;
  const cannot = rules.cannot.filter(([words]) => words.test(goal)).map(([, said]) => said);
  const place = otherPlace(text, scenario);
  if (place) cannot.push(`Rules in ${place}. Keystone holds no policies for it.`);
  if (!subject) cannot.push("You did not name what this demonstration's rules cover, so its answer may not apply to your goal.");
  else if (!trade) cannot.push(rules.otherwise);
  return { level: subject && trade && !cannot.length ? "supported" : "partial", cannot };
}

export function assessGoal(text: string, scenarios: readonly Scenario[], opened?: Scenario): Assessment {
  const found = (opened ? [opened] : scenarios).flatMap((scenario) => {
    const match = assess(text, scenario, !!opened);
    return match ? [{ scenario, ...match }] : [];
  });
  const best = found.find((f) => f.level === "supported") ?? found[0];
  if (!best) {
    return { level: "unsupported", reason: "Keystone does not hold enough relevant organisation policies for this goal to give a trustworthy verdict. Nothing was contacted." };
  }
  return { level: best.level, scenario: best.scenario, can: best.scenario.coverage.can, cannot: [...best.cannot, ...best.scenario.coverage.limits] };
}
