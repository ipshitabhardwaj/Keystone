/**
 * The only way Keystone talks to organisations: the OAW browser runtime. Facts are
 * taken from the receipts of website actions, never from anything a model writes.
 */
import { setActionWindowPrompt } from "../runtime/action-transport.js";
import { Engine, type Receipt, type TraceDetail } from "../runtime/engine.js";
import type { Admission } from "../core/admission.js";
import { validateContract, type RuleContract } from "../core/contract.js";
import { ORGANISATIONS } from "../scenarios/index.js";
import { byId } from "./dom.js";

export interface Reading {
  orgId: string;
  contract: RuleContract | null;
  error: string;
  readAt: Date;
}

/** Where one organisation is while it is being asked. Each comes from a real runtime event. */
export type Stage = "consent" | "contacting" | "reading" | "answered";

export class Gateway {
  /** Set by the page to show progress. */
  onStage: (orgId: string, stage: Stage) => void = () => {};

  private engine: Engine | null = null;
  private collected = new Map<string, Reading>();
  private requested = new Map<string, Receipt>();
  private originIds = new Map<string, string>();
  /** Set only from the server's clearance of the goal on screen. No clearance, no discovery. */
  private cleared: Admission | null = null;

  constructor(private readonly log: (text: string) => void) {
    setActionWindowPrompt(({ url, origin, signal }) => this.askToOpen(url, origin, signal));
  }

  private async connect(): Promise<Engine> {
    if (this.engine) return this.engine;
    // One engine per page, so "Allow for this session" means what it says.
    const engine = new Engine({ originUrl: location.origin });
    engine.onConsent = (info) => {
      this.stage(info.peerOrigin, "consent");
      return this.askConsent(info.peerOrigin, info.peerLabel ?? info.peerOrigin, info.requestText);
    };
    engine.trace.addEventListener("event", (event) => {
      const detail = (event as CustomEvent<TraceDetail>).detail;
      if (detail.phase === "start" && detail.peerOrigin) {
        if (detail.kind === "remote_fetch") this.stage(detail.peerOrigin, "contacting");
        if (detail.kind === "remote_call") this.stage(detail.peerOrigin, "reading");
      }
      if (detail.error) this.log(`Problem${detail.peerOrigin ? ` with ${detail.peerOrigin}` : ""}: ${detail.error}`);
    });
    const execute = engine.actions.execute.bind(engine.actions);
    engine.actions.execute = async (plan, confirm, invocationId) => {
      const receipts = await execute(plan, confirm, invocationId);
      plan.forEach((item, i) => this.capture(item.entry.base, item.entry.name, item.args, receipts?.[i]));
      return receipts;
    };
    await engine.loadTop();
    this.engine = engine;
    return engine;
  }

  /** Which organisation a result came from is decided by its address, not by its content. */
  private capture(base: string, name: string, args: Record<string, unknown>, receipt: Receipt | undefined): void {
    if (name.endsWith("evaluate_goal") && receipt?.status === "succeeded") {
      this.log(`Goal analyst ran the solver: ${(receipt.result as { status?: string }).status}.`);
      return;
    }
    const url = new URL(base, location.href);
    const id = this.originIds.get(url.origin);
    if (!id || !receipt) return;
    if (name.endsWith("request_exception")) {
      this.requested.set(String(args["permitId"]), receipt);
      return;
    }
    if (!name.endsWith("get_rules")) return;
    let error = receipt.status === "succeeded" ? "" : /503/.test(receipt.error ?? "") ? "its service is offline" : (receipt.error ?? `read ${receipt.status}`);
    let contract: RuleContract | null = null;
    if (!error) {
      const checked = validateContract(receipt.result, ORGANISATIONS.find((d) => d.id === id)?.scope);
      if (!checked.ok) error = `rejected its rule document: ${checked.errors.slice(0, 3).join("; ")}`;
      else if (checked.value.organisation.id !== id) error = `its document claims to be ${checked.value.organisation.id}`;
      else contract = checked.value;
    }
    this.collected.set(id, { orgId: id, contract, error, readAt: new Date() });
    this.onStage(id, "answered");
    this.log(contract ? `Read ${contract.rules.length} rule${contract.rules.length === 1 ? "" : "s"} from ${url.origin} (revision ${contract.revision}).` : `${url.origin}: ${error}`);
  }

  /** Events name a peer by host or by origin; both point to the same organisation. */
  private stage(peer: string, stage: Stage): void {
    for (const [origin, id] of this.originIds) if (origin === peer || new URL(origin).host === peer) this.onStage(id, stage);
  }

  /** The addresses allowed by this site's own manifest, keyed to organisation ids. */
  async organisations(): Promise<{ id: string; origin: string }[]> {
    const manifest = (await (await fetch("agent-manifest.json", { cache: "no-store" })).json()) as { allowed_peers: string[] };
    const network = (await (await fetch("keystone.hocon", { cache: "no-store" })).json()) as { tools: { tools?: string[] }[] };
    const peers = (network.tools[0]?.tools ?? []).filter((t) => t.startsWith("http")).map((t) => new URL(t)).filter((u) => manifest.allowed_peers.includes(u.origin));
    const list = peers.map((u) => ({ id: u.pathname.slice(1), origin: u.origin }));
    this.originIds = new Map(list.map((o) => [o.origin, o.id]));
    return list;
  }

  /** The valid rule documents received so far in this investigation. */
  contracts(): RuleContract[] {
    return [...this.collected.values()].flatMap((r) => (r.contract ? [r.contract] : []));
  }

  readings(): Map<string, Reading> {
    return new Map(this.collected);
  }

  begin(admission: Admission): void {
    this.cleared = admission;
    this.collected = new Map();
  }

  /** One message to Keystone's agents. What they read arrives through capture(). */
  async ask(message: string): Promise<string> {
    if (!this.cleared) throw new Error("Nothing is contacted until the server has cleared this goal.");
    const engine = await this.connect();
    return engine.run(message);
  }

  /** The goal changed: the earlier clearance does not carry over. */
  withdraw(): void {
    this.cleared = null;
  }

  get admitted(): boolean {
    return this.cleared !== null;
  }

  /** Records that an organisation could not be read, when no receipt said why. */
  missed(id: string, error: string): void {
    if (!this.collected.has(id)) this.collected.set(id, { orgId: id, contract: null, error, readAt: new Date() });
  }

  /** Sends a request to the owner. Returns the owner's answer, which is at most "pending". */
  async requestPermit(permitId: string): Promise<{ ok: boolean; message: string }> {
    const engine = await this.connect();
    this.requested.delete(permitId);
    await engine.run(`Request permit ${permitId}.`);
    const receipt = this.requested.get(permitId);
    if (!receipt) return { ok: false, message: "The request never reached the organisation." };
    const result = receipt.result as { ok?: boolean; status?: string } | undefined;
    if (receipt.status !== "succeeded" || !result?.ok) {
      return { ok: false, message: receipt.status === "unknown" ? "Outcome unknown. Re-read the rules to check." : (receipt.error ?? "Not recorded.") };
    }
    return { ok: true, message: `Recorded by the organisation as ${result.status}.` };
  }

  private askConsent(origin: string, label: string, request: string): Promise<"allow" | "always" | "decline"> {
    const dialog = byId<HTMLDialogElement>("consent");
    byId("consent-title").textContent = `Contact ${label}?`;
    byId("consent-origin").textContent = origin;
    byId("consent-request").textContent = request;
    dialog.returnValue = "decline";
    return new Promise((resolve) => {
      dialog.addEventListener("close", () => resolve(dialog.returnValue === "allow" || dialog.returnValue === "always" ? dialog.returnValue : "decline"), { once: true });
      dialog.showModal();
    });
  }

  private askToOpen(url: string, origin: string, signal: AbortSignal | undefined): Promise<Window> {
    const dialog = byId<HTMLDialogElement>("popup-prompt");
    const open = byId<HTMLButtonElement>("popup-open");
    const cancel = byId<HTMLButtonElement>("popup-cancel");
    byId("popup-title").textContent = "Send your request";
    byId("popup-origin").textContent = origin;
    return new Promise((resolve, reject) => {
      const done = (): void => {
        open.onclick = cancel.onclick = dialog.oncancel = null;
        signal?.removeEventListener("abort", stop);
        dialog.close();
      };
      const stop = (): void => {
        done();
        reject(new Error("Request cancelled before it was sent."));
      };
      open.onclick = () => {
        // Must happen inside the click, or the browser blocks the window.
        const popup = window.open(url, "_blank", "popup,width=540,height=640");
        if (!popup) return stop();
        done();
        resolve(popup);
      };
      cancel.onclick = stop;
      dialog.oncancel = stop;
      signal?.addEventListener("abort", stop, { once: true });
      dialog.showModal();
    });
  }
}
