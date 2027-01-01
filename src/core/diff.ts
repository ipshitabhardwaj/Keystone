/** What changed between two readings, in words. Computed from documents and solver results. */
import type { RuleContract } from "./contract.js";
import type { OptionStatus, Result } from "./solver.js";

export interface Change {
  kind: "policy" | "decision" | "availability" | "outcome";
  orgId: string | null;
  text: string;
}

export const STATUS_WORDS: Record<OptionStatus, string> = {
  open: "open",
  needs_permission: "needs permission",
  uncertain: "uncertain",
  unread: "not verified",
  depends: "depends on your answer",
  closed: "closed",
};

export function diffReadings(
  before: { contracts: RuleContract[]; result: Result },
  after: { contracts: RuleContract[]; result: Result },
  optionName: (wants: string[]) => string,
): Change[] {
  const changes: Change[] = [];
  const old = new Map(before.contracts.map((c) => [c.organisation.id, c]));
  const now = new Map(after.contracts.map((c) => [c.organisation.id, c]));
  for (const [id, contract] of old) {
    if (!now.has(id)) changes.push({ kind: "availability", orgId: id, text: `${contract.organisation.name} can no longer be read.` });
  }
  for (const [id, contract] of now) {
    const name = contract.organisation.name;
    const previous = old.get(id);
    if (!previous) continue;
    if (contract.amendment !== previous.amendment) {
      changes.push({ kind: "policy", orgId: id, text: contract.amendment ? `${name} amended its policy: ${contract.amendment}.` : `${name} withdrew its amendment.` });
    }
    for (const rule of contract.rules) {
      const was = previous.rules.find((r) => r.id === rule.id);
      if (!was) changes.push({ kind: "policy", orgId: id, text: `New rule from ${name}: ${rule.title}.` });
      else if (JSON.stringify([was.type, was.when, was.then, was.certainty]) !== JSON.stringify([rule.type, rule.when, rule.then, rule.certainty])) {
        changes.push({ kind: "policy", orgId: id, text: `${name} changed the rule: ${rule.title}.` });
      }
    }
    for (const rule of previous.rules) {
      if (!contract.rules.some((r) => r.id === rule.id)) changes.push({ kind: "policy", orgId: id, text: `${name} removed the rule: ${rule.title}.` });
    }
    for (const permit of contract.permits) {
      const was = previous.permits.find((p) => p.id === permit.id);
      if (!was || was.status === permit.status) continue;
      const said: Record<string, string> = {
        approved: `${name} approved: ${permit.title}.`,
        rejected: `${name} rejected: ${permit.title}.`,
        pending: `${name} recorded your request: ${permit.title}.`,
        stale: `Out of date: “${permit.title}” was made against terms ${name} has since changed.`,
        available: `${name} cleared its record of: ${permit.title}.`,
      };
      changes.push({ kind: "decision", orgId: id, text: said[permit.status] ?? "" });
    }
  }
  for (const option of after.result.options) {
    const was = before.result.options.find((o) => o.key === option.key);
    if (!was) continue;
    if (was.status !== option.status) {
      changes.push({ kind: "outcome", orgId: null, text: `${optionName(option.wants)}: ${STATUS_WORDS[was.status]} → ${STATUS_WORDS[option.status]}.` });
    } else if (JSON.stringify(was.repairs.map((r) => r.permits)) !== JSON.stringify(option.repairs.map((r) => r.permits))) {
      changes.push({ kind: "outcome", orgId: null, text: `${optionName(option.wants)}: the permissions needed have changed.` });
    }
  }
  return changes;
}

/** The terms of one organisation's permits and rules that differ, field by field. */
export function termChanges(before: RuleContract, after: RuleContract, label: (fact: string) => string, money: (amount: number) => string): string[] {
  const out: string[] = [];
  for (const permit of after.permits) {
    const was = before.permits.find((p) => p.id === permit.id);
    if (!was) {
      out.push(`New permission offered: ${permit.title}.`);
      continue;
    }
    const parts: string[] = [];
    if (was.fee !== permit.fee) parts.push(`the fee goes from ${money(was.fee)} to ${money(permit.fee)}`);
    if (was.days !== permit.days) parts.push(`it now takes ${permit.days} days instead of ${was.days}`);
    const added = permit.prerequisites.filter((f) => !was.prerequisites.includes(f));
    const dropped = was.prerequisites.filter((f) => !permit.prerequisites.includes(f));
    if (added.length) parts.push(`you now need ${added.map(label).join(" and ")} first`);
    if (dropped.length) parts.push(`you no longer need ${dropped.map(label).join(" and ")} first`);
    if (parts.length) out.push(`${permit.title}: ${parts.join(", and ")}.`);
  }
  for (const rule of after.rules) {
    if (!before.rules.some((r) => r.id === rule.id)) out.push(`New rule: ${rule.title}.`);
  }
  for (const rule of before.rules) {
    if (!after.rules.some((r) => r.id === rule.id)) out.push(`Rule removed: ${rule.title}.`);
  }
  return out;
}
