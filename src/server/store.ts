/** One organisation's own record of requests, decisions and policy, kept in its own files. */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { Permit, RuleContract } from "../core/contract.js";

export interface AccessRequest {
  id: string;
  organisation: string;
  permitId: string;
  summary: string;
  status: "pending" | "approved" | "rejected";
  /** Fingerprint of the terms the request was made against. */
  terms: string;
  createdAt: string;
  decidedAt?: string;
}

export interface PolicyState {
  amended: boolean;
  offline: boolean;
  changes: number;
}

export interface Amendment {
  title: string;
  apply(contract: RuleContract): void;
}

export const MAX_RECORDS = 200;
export type Outcome<T> = { ok: true; value: T } | { ok: false; status: 400 | 404 | 409 | 429; error: string };
const fail = (status: 400 | 404 | 409 | 429, error: string): Outcome<never> => ({ ok: false, status, error });

/** What a permit currently means: its own conditions and the rule it would set aside. */
function terms(contract: RuleContract, permit: Permit): string {
  const effect = permit.effect;
  const rule = effect.kind === "waive" ? contract.rules.find((r) => r.id === effect.ruleId) : undefined;
  const text = JSON.stringify([permit.effect, permit.prerequisites, permit.days, permit.fee, permit.description, rule && [rule.type, rule.when, rule.then, rule.waivable, rule.authority]]);
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

export class OrgStore {
  private readonly file: string;
  private readonly stateFile: string;
  private readonly orgId: string;

  constructor(private readonly contract: RuleContract, folder: string, readonly amendment?: Amendment) {
    mkdirSync(folder, { recursive: true });
    this.orgId = contract.organisation.id;
    this.file = join(folder, `${this.orgId}.json`);
    this.stateFile = join(folder, `${this.orgId}.policy.json`);
  }

  private load<T>(file: string, empty: T): T {
    try {
      return JSON.parse(readFileSync(file, "utf8")) as T;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty;
      throw error;
    }
  }

  private write(file: string, value: unknown): void {
    writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2));
    renameSync(`${file}.tmp`, file);
  }

  policy(): PolicyState {
    return this.load<PolicyState>(this.stateFile, { amended: false, offline: false, changes: 0 });
  }

  setPolicy(amended: unknown, offline: unknown): Outcome<PolicyState> {
    if (typeof amended !== "boolean" || typeof offline !== "boolean") return fail(400, "amended and offline must be true or false");
    if (amended && !this.amendment) return fail(400, "this organisation has no amendment to publish");
    const now = this.policy();
    if (now.amended === amended && now.offline === offline) return { ok: true, value: now };
    const next = { amended, offline, changes: now.changes + 1 };
    this.write(this.stateFile, next);
    return { ok: true, value: next };
  }

  /** The rules and permits in force, before any request is taken into account. */
  private current(): RuleContract {
    const contract = structuredClone(this.contract);
    if (this.policy().amended && this.amendment) {
      this.amendment.apply(contract);
      contract.amendment = this.amendment.title;
    }
    return contract;
  }

  requests(): AccessRequest[] {
    const records = this.load<AccessRequest[]>(this.file, []);
    // A damaged or foreign record must not silently count as a decision, or as none.
    for (const r of records) {
      if (r.organisation !== this.orgId || !this.owns(r.permitId) || !["pending", "approved", "rejected"].includes(r.status)) {
        throw new Error(`${this.file} holds a record that is not this organisation's; reset the demo data`);
      }
    }
    return records;
  }

  private owns(permitId: string): boolean {
    return this.contract.permits.some((p) => p.id === permitId && p.authority === this.orgId);
  }

  reset(): void {
    this.write(this.file, []);
    this.write(this.stateFile, { amended: false, offline: false, changes: this.policy().changes + 1 });
  }

  private outdated(contract: RuleContract, request: AccessRequest): boolean {
    const permit = contract.permits.find((p) => p.id === request.permitId);
    return !permit || terms(contract, permit) !== request.terms;
  }

  /** The published contract with this organisation's decisions applied. */
  published(): RuleContract {
    const contract = this.current();
    const requests = this.requests();
    const waive: string[] = [];
    for (const permit of contract.permits) {
      const latest = requests.filter((r) => r.permitId === permit.id).at(-1);
      if (!latest) continue;
      // A decision made about different terms decides nothing about these.
      permit.status = this.outdated(contract, latest) ? "stale" : latest.status;
      if (permit.status === "approved" && permit.effect.kind === "waive") waive.push(permit.effect.ruleId);
    }
    for (const rule of contract.rules) if (waive.includes(rule.id)) rule.status = "waived";
    contract.revision = 1 + requests.length + requests.filter((r) => r.decidedAt).length + this.policy().changes;
    return contract;
  }

  create(permitId: unknown, summary: unknown): Outcome<AccessRequest> {
    if (typeof permitId !== "string" || typeof summary !== "string" || summary.length > 300) return fail(400, "permitId and a summary of at most 300 characters are required");
    const contract = this.current();
    const permit = contract.permits.find((p) => p.id === permitId && p.authority === this.orgId);
    if (!permit) return fail(400, "this organisation issues no such permit");
    const requests = this.requests();
    const open = requests.find((r) => r.permitId === permitId && r.status !== "rejected" && !this.outdated(contract, r));
    if (open) return { ok: true, value: open }; // Asking twice creates nothing new.
    if (requests.length >= MAX_RECORDS) return fail(429, "too many records; staff must reset the demo data");
    const request: AccessRequest = {
      id: randomUUID(), organisation: this.orgId, permitId, summary, status: "pending",
      terms: terms(contract, permit), createdAt: new Date().toISOString(),
    };
    this.write(this.file, [...requests, request]);
    return { ok: true, value: request };
  }

  decide(id: string, decision: unknown): Outcome<AccessRequest> {
    if (decision !== "approved" && decision !== "rejected") return fail(400, 'decision must be "approved" or "rejected"');
    const requests = this.requests();
    const request = requests.find((r) => r.id === id);
    if (!request) return fail(404, "this organisation has no request with that id");
    if (request.status !== "pending") return fail(409, `that request is already ${request.status}`);
    if (this.outdated(this.current(), request)) return fail(409, "the terms have changed since this request; the applicant must ask again");
    request.status = decision;
    request.decidedAt = new Date().toISOString();
    this.write(this.file, requests);
    return { ok: true, value: request };
  }
}
