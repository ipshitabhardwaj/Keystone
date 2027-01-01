/**
 * keystone.rules/v2: the portable rule format an organisation publishes.
 *
 * Facts are booleans. A rule is one of two shapes:
 *   forbid  - the facts in `when` may not all be true at once
 *   require - when every fact in `when` is true, every fact in `then` must be true
 */

export const CONTRACT_VERSION = "keystone.rules/v2";

/** choice: the user may do it. obtainable: the user may get it. circumstance: true or false about the user. */
export type VocabularyKind = "choice" | "obtainable" | "circumstance";

export interface VocabularyFact {
  id: string;
  label: string;
  kind: VocabularyKind;
}

/** A fact that only its owning organisation can make true, for example a consent letter. */
export interface GrantFact {
  id: string;
  label: string;
}

export interface Rule {
  id: string;
  owner: string;
  title: string;
  description: string;
  type: "forbid" | "require";
  when: string[];
  then: string[];
  waivable: boolean;
  /** Organisation that may approve an exception. For v1 it is always the owner. */
  authority: string;
  source: { document: string; section: string };
  status: "active" | "waived";
  /** unsettled: the organisation says this rule is under review, so nothing that depends on it is certain. */
  certainty: "settled" | "unsettled";
}

export type PermitEffect = { kind: "waive"; ruleId: string } | { kind: "grant"; fact: string };
/** stale: a request or approval made against terms the organisation has since changed. */
export type PermitStatus = "available" | "pending" | "approved" | "rejected" | "stale";

export interface Permit {
  id: string;
  authority: string;
  title: string;
  description: string;
  effect: PermitEffect;
  /** Facts that must be achievable before the authority will consider this permit. */
  prerequisites: string[];
  /** The organisation's own stated processing time and fee. */
  days: number;
  fee: number;
  status: PermitStatus;
}

export interface RuleContract {
  contract: typeof CONTRACT_VERSION;
  organisation: { id: string; name: string; role: string };
  revision: number;
  /** Title of a policy amendment the organisation has published, or "". */
  amendment: string;
  facts: GrantFact[];
  rules: Rule[];
  permits: Permit[];
}

export interface Goal {
  id: string;
  label: string;
  /** The goal holds when every fact of at least one of these lists is true. */
  anyOf: string[][];
}

export type Validation = { ok: true; value: RuleContract } | { ok: false; errors: string[] };

const ID = /^[a-z][a-z0-9_.-]{0,79}$/;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Checks a document that arrived from another origin. Nothing is trusted before this. */
export function validateContract(input: unknown, scope?: readonly string[]): Validation {
  const errors: string[] = [];
  const need = (condition: boolean, message: string): boolean => {
    if (!condition) errors.push(message);
    return condition;
  };
  const text = (v: unknown, where: string): void => {
    need(typeof v === "string" && v.length > 0 && v.length <= 600, `${where} must be 1-600 characters of text`);
  };
  const id = (v: unknown, where: string): void => {
    need(typeof v === "string" && ID.test(v), `${where} is not a valid id`);
  };
  const ids = (v: unknown, where: string, min: number): void => {
    if (need(Array.isArray(v) && v.length >= min && v.length <= 20, `${where} must list ${min}-20 facts`)) {
      (v as unknown[]).forEach((item, i) => id(item, `${where}[${i}]`));
    }
  };
  const list = (v: unknown, where: string): Record<string, unknown>[] => {
    if (!need(Array.isArray(v) && v.length <= 50, `${where} must be a list of at most 50`)) return [];
    return (v as unknown[]).filter((item, i): item is Record<string, unknown> => need(isRecord(item), `${where}[${i}] must be an object`));
  };

  if (!isRecord(input)) return { ok: false, errors: ["contract must be an object"] };
  need(input["contract"] === CONTRACT_VERSION, `unsupported contract version: ${String(input["contract"])}`);
  need(Number.isInteger(input["revision"]), "revision must be an integer");
  need(typeof input["amendment"] === "string" && input["amendment"].length <= 200, "amendment must be text");

  const org = isRecord(input["organisation"]) ? input["organisation"] : {};
  id(org["id"], "organisation.id");
  text(org["name"], "organisation.name");
  text(org["role"], "organisation.role");
  const orgId = String(org["id"]);

  const facts = list(input["facts"], "facts");
  const factIds = new Set<string>();
  for (const fact of facts) {
    id(fact["id"], "fact.id");
    text(fact["label"], "fact.label");
    // An organisation can only declare grant facts in its own namespace.
    need(String(fact["id"]).startsWith(`${orgId}.`), `fact ${String(fact["id"])} is outside the ${orgId}. namespace`);
    factIds.add(String(fact["id"]));
  }

  const ruleById = new Map<string, Record<string, unknown>>();
  for (const rule of list(input["rules"], "rules")) {
    const name = `rule ${String(rule["id"])}`;
    id(rule["id"], `${name}.id`);
    need(!ruleById.has(String(rule["id"])), `${name} is declared twice`);
    ruleById.set(String(rule["id"]), rule);
    text(rule["title"], `${name}.title`);
    text(rule["description"], `${name}.description`);
    need(rule["owner"] === orgId, `${name} claims owner ${String(rule["owner"])}, but ${orgId} published it`);
    need(rule["authority"] === orgId, `${name} names another organisation as authority`);
    need(rule["type"] === "forbid" || rule["type"] === "require", `${name}.type is unknown`);
    ids(rule["when"], `${name}.when`, 1);
    ids(rule["then"], `${name}.then`, rule["type"] === "require" ? 1 : 0);
    // Keystone relies on this to know which organisations can matter to a goal.
    if (scope && Array.isArray(rule["when"])) {
      need(rule["when"].some((f) => scope.includes(String(f)) || String(f).startsWith(`${orgId}.`)), `${name} is triggered only by facts outside this organisation's remit`);
    }
    need(rule["certainty"] === "settled" || rule["certainty"] === "unsettled", `${name}.certainty is unknown`);
    if (rule["type"] === "forbid") need(Array.isArray(rule["then"]) && rule["then"].length === 0, `${name}: forbid takes no "then"`);
    need(typeof rule["waivable"] === "boolean", `${name}.waivable must be true or false`);
    need(rule["status"] === "active" || rule["status"] === "waived", `${name}.status is unknown`);
    need(!(rule["status"] === "waived" && rule["waivable"] !== true), `${name} is hard and cannot be waived`);
    const source = isRecord(rule["source"]) ? rule["source"] : {};
    text(source["document"], `${name}.source.document`);
    text(source["section"], `${name}.source.section`);
  }

  const permitIds = new Set<string>();
  for (const permit of list(input["permits"], "permits")) {
    const name = `permit ${String(permit["id"])}`;
    id(permit["id"], `${name}.id`);
    need(!permitIds.has(String(permit["id"])), `${name} is declared twice`);
    permitIds.add(String(permit["id"]));
    need(String(permit["id"]).startsWith(`${orgId}.`), `${name} is outside the ${orgId}. namespace`);
    need(permit["authority"] === orgId, `${name} names another organisation as authority`);
    text(permit["title"], `${name}.title`);
    text(permit["description"], `${name}.description`);
    ids(permit["prerequisites"], `${name}.prerequisites`, 0);
    need(Number.isInteger(permit["days"]) && Number(permit["days"]) >= 0 && Number(permit["days"]) <= 365, `${name}.days must be 0-365`);
    need(typeof permit["fee"] === "number" && permit["fee"] >= 0 && permit["fee"] <= 100000, `${name}.fee must be 0-100000`);
    need(["available", "pending", "approved", "rejected", "stale"].includes(String(permit["status"])), `${name}.status is unknown`);
    const effect = isRecord(permit["effect"]) ? permit["effect"] : {};
    if (effect["kind"] === "waive") {
      const target = ruleById.get(String(effect["ruleId"]));
      need(target !== undefined, `${name} waives a rule that ${orgId} does not publish`);
      if (target) need(target["waivable"] === true, `${name} targets a hard rule`);
    } else if (effect["kind"] === "grant") {
      need(factIds.has(String(effect["fact"])), `${name} grants a fact that ${orgId} does not own`);
    } else {
      need(false, `${name}.effect.kind is unknown`);
    }
  }

  return errors.length ? { ok: false, errors } : { ok: true, value: input as unknown as RuleContract };
}
