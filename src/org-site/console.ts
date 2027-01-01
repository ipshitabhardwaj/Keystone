/** The organisation's staff page: its published rules and the requests waiting for it. */
import type { RuleContract } from "../core/contract.js";
import { KEYSTONE } from "./config.js";

interface AccessRequest {
  id: string;
  permitId: string;
  summary: string;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
  decidedAt?: string;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}
const get = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;

async function call<T>(path: string, body?: unknown): Promise<T> {
  const init: RequestInit = body === undefined ? { cache: "no-store" } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  const response = await fetch(new URL(`api/${path}`, location.href), init);
  if (!response.ok) throw new Error(((await response.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${response.status}`);
  return (await response.json()) as T;
}

let last = "";

interface Policy {
  amended: boolean;
  offline: boolean;
  amendment: string | null;
}

/** Staff can publish a drafted change of policy, or take the public service offline. */
function renderPolicy(policy: Policy | null): void {
  const box = get("policy");
  if (!policy) return box.replaceChildren();
  const toggle = (label: string, amended: boolean, offline: boolean): HTMLButtonElement => {
    const button = el("button", label);
    button.addEventListener("click", async () => {
      button.disabled = true;
      await call("policy", { amended, offline }).catch((error: Error) => say(error.message));
      last = "";
      await refresh();
    });
    return button;
  };
  const rows: HTMLElement[] = [];
  if (policy.amendment) {
    rows.push(el("p", `Drafted amendment: ${policy.amendment}`), el("p", policy.amended ? "Published and in force." : "Not published.", "meta"));
    rows.push(toggle(policy.amended ? "Withdraw the amendment" : "Publish the amendment", !policy.amended, policy.offline));
  }
  rows.push(el("p", policy.offline ? "The public service is offline: nobody can read these rules." : "The public service is online.", "meta"));
  rows.push(toggle(policy.offline ? "Go back online" : "Take the service offline", policy.amended, !policy.offline));
  box.replaceChildren(...rows);
}

const say = (text: string): void => {
  get("message").textContent = text;
  get("message").hidden = !text;
};

async function refresh(): Promise<void> {
  // While offline the public rules cannot be read, but staff can still work.
  const [contract, session] = await Promise.all([call<RuleContract>("contract").catch(() => null), call<{ signedIn: boolean }>("session")]);
  const requests = session.signedIn ? await call<AccessRequest[]>("requests") : [];
  get("signin").hidden = session.signedIn;
  get("staff").hidden = get("staff-tools").hidden = !session.signedIn;
  const policy = session.signedIn ? await call<Policy>("policy") : null;
  const now = JSON.stringify([contract, requests, policy, session.signedIn]);
  if (now === last) return;
  last = now;
  renderPolicy(policy);
  if (!contract) {
    get("role").textContent = "Public service offline";
    get("rules").replaceChildren();
  }
  renderInbox(contract, requests);
  if (!contract) return;
  document.title = `${contract.organisation.name} · staff console`;
  get("name").textContent = contract.organisation.name;
  get("role").textContent = contract.organisation.role;

  const rules = get("rules");
  rules.replaceChildren(
    ...contract.rules.map((rule) => {
      const card = el("article", "", "card");
      card.append(
        el("h3", rule.title),
        el("p", rule.description),
        el("p", `${rule.source.document} · ${rule.source.section} · ${rule.waivable ? "waivable" : "hard rule"} · ${rule.status === "waived" ? "exception approved" : rule.certainty === "unsettled" ? "under review" : "in force"}`, "meta"),
      );
      return card;
    }),
  );

}

function renderInbox(contract: RuleContract | null, requests: AccessRequest[]): void {
  const inbox = get("inbox");
  if (!requests.length) {
    inbox.replaceChildren(el("p", !contract || contract.permits.length ? "No requests yet." : "This organisation issues no permits.", "empty"));
    return;
  }
  inbox.replaceChildren(
    ...[...requests].reverse().map((request) => {
      const permit = contract?.permits.find((p) => p.id === request.permitId);
      const card = el("article", "", `card request ${request.status}`);
      card.append(el("h3", permit?.title ?? request.permitId), el("p", request.summary), el("p", `${permit?.status === "stale" ? "terms have changed since · " : ""}${request.status} · received ${new Date(request.createdAt).toLocaleString()}`, "meta"));
      if (request.status === "pending") {
        const row = el("div", "", "row");
        for (const [decision, label] of [["approved", "Approve"], ["rejected", "Reject"]] as const) {
          const button = el("button", label, decision === "approved" ? "primary" : "");
          button.addEventListener("click", async () => {
            button.disabled = true;
            try {
              await call(`requests/${request.id}/decision`, { decision });
              say("");
            } catch (error) {
              say((error as Error).message);
            }
            last = "";
            await refresh();
          });
          row.append(button);
        }
        card.append(row);
      }
      return card;
    }),
  );
}

(get("keystone") as HTMLAnchorElement).href = KEYSTONE;
get("reset").addEventListener("click", async () => {
  await call("reset", {});
  await refresh();
});
get("login").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = get("code") as HTMLInputElement;
  try {
    await call("login", { code: input.value });
    input.value = "";
    get("login-error").textContent = "";
    await refresh();
  } catch (error) {
    get("login-error").textContent = (error as Error).message;
  }
});
get("logout").addEventListener("click", async () => {
  await call("logout", {});
  await refresh();
});
const tick = (): void => void refresh().catch((error: Error) => (get("role").textContent = `Cannot reach this organisation's server: ${error.message}`));
tick();
setInterval(tick, 2000);
