/**
 * Keystone's own endpoints: clearing a goal for investigation, reading sentences, and the optional model router its agents
 * run on. It holds no approvals and has no way to make one.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { MAX_GOAL } from "../core/goal.js";
import { MAX_TEXT, type Fact } from "../core/interpret.js";
import { findScenario, ORG_IDS, SCENARIOS } from "../scenarios/index.js";
import { admit, INVESTIGATION_FIELDS } from "./admission.js";
import { assessGoal } from "./coverage.js";
import { conflicts } from "./integrity.js";
import { clientOf, ownJson, readBody, send } from "./http.js";
import { interpret, readGoal, type ModelConfig } from "./interpreter.js";

/** A public address must not let strangers spend the owner's model credit without limit. */
function limiter(perMinute: number, perDay: number): (client: string) => boolean {
  const recent = new Map<string, number[]>();
  let day = { date: "", used: 0 };
  return (client) => {
    const now = Date.now();
    const today = new Date(now).toISOString().slice(0, 10);
    if (day.date !== today) day = { date: today, used: 0 };
    const calls = (recent.get(client) ?? []).filter((t) => now - t < 60_000);
    if (calls.length >= perMinute || day.used >= perDay) return false;
    if (recent.size > 1000) recent.clear();
    recent.set(client, [...calls, now]);
    day.used++;
    return true;
  };
}

/** The only tools Keystone's published networks have. Anything else is not our agents. */
const TOOLS = new Set<string>([...ORG_IDS, "goal_analyst", "website_plan_discovery", "website_evaluate_goal", "website_get_rules", "website_request_exception"]);

export function keystoneApi(origin: string, config: ModelConfig | null, behindProxy: boolean) {
  const sentences = limiter(10, 300);
  const agents = limiter(60, 1500);

  /** Forwards one agent turn to the model, adding the key here so no browser ever has it. */
  async function inference(req: IncomingMessage, res: ServerResponse, model: ModelConfig): Promise<void> {
    // The runtime shows a plain-text refusal from a site-paid router to the visitor as it is.
    const refuse = (status: number, text: string): void => send(res, status, text, "text/plain; charset=utf-8");
    if (req.headers.origin !== origin) return refuse(403, "Only this site's own pages may use its model.");
    if (!agents(clientOf(req, behindProxy))) return refuse(429, "This demo's model limit is reached. Try again later.");
    let asked: { messages?: unknown; tools?: unknown };
    try {
      asked = JSON.parse(await readBody(req, 120_000)) as typeof asked;
    } catch {
      return refuse(400, "The request was not a small JSON document.");
    }
    const { messages, tools = [] } = asked;
    const named = (t: unknown): boolean => TOOLS.has(String((t as { function?: { name?: unknown } })?.function?.name));
    if (!Array.isArray(messages) || !messages.length || messages.length > 60 || !Array.isArray(tools) || !tools.every(named)) {
      return refuse(400, "This model serves only Keystone's own agents.");
    }
    try {
      const reply = await fetch(`${model.baseUrl}/chat/completions`, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(model.timeoutMs ?? 45_000),
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${model.apiKey}` },
        // The model, size and temperature are chosen here, whatever the page asked for.
        body: JSON.stringify({ model: model.model, messages, stream: true, temperature: 0, max_tokens: 2000, ...(tools.length ? { tools, tool_choice: "auto" } : {}) }),
      });
      if (!reply.ok || !reply.body) throw new Error(`HTTP ${reply.status}`);
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      Readable.fromWeb(reply.body as import("node:stream/web").ReadableStream)
        .on("error", () => res.end())
        .pipe(res);
    } catch (error) {
      console.error(`[agents] model call failed: ${(error as Error).name} ${(error as Error).message.slice(0, 80)}`);
      refuse(502, "The model service did not answer.");
    }
  }

  const api = async (req: IncomingMessage, res: ServerResponse, path: string): Promise<void> => {
    if (req.method === "GET" && path === "/api/config") return send(res, 200, { model: config?.model ?? null });
    if (req.method === "POST" && path === "/api/investigation") {
      const body = await ownJson(req, res, origin, INVESTIGATION_FIELDS);
      if (!body) return;
      const decision = admit(body);
      return send(res, decision.status, decision.body);
    }
    if (req.method === "POST" && path === "/api/goal") return goal(req, res);
    if (req.method === "POST" && path === "/api/interpret") return rule(req, res);
    send(res, 404, { error: "not found" });
  };

  /** Says whether a typed goal is covered, and only then reads it. Without a scenario, looks across all. */
  async function goal(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await ownJson(req, res, origin, ["text", "scenario"]);
    if (!body) return;
    const text = body["text"];
    if (typeof text !== "string" || !text.trim() || text.length > MAX_GOAL) return send(res, 400, { error: `send 1-${MAX_GOAL} characters of text` });
    const opened = body["scenario"] === undefined ? undefined : findScenario(body["scenario"]);
    if (body["scenario"] !== undefined && !opened) return send(res, 400, { error: "unknown scenario" });
    const found = assessGoal(text.trim(), SCENARIOS, opened);
    // Nothing is read, by a model or otherwise, for a goal no scenario covers.
    if (found.level === "unsupported") return send(res, 200, { outcome: found.level, reason: found.reason });
    // The front page reads with word patterns only; a model is used once a scenario is open.
    const model = opened ? config : null;
    if (model && !sentences(clientOf(req, behindProxy))) return send(res, 429, { error: "interpretation limit reached; try again later" });
    const reading = await readGoal(text.trim(), model, found.scenario);
    // A model's reading is held to the person's own words like any other.
    const choices = found.scenario.choicesOf(reading);
    const questions = conflicts(found.scenario, text.trim(), choices, reading.answers);
    if (questions.length) return send(res, 200, { outcome: "clarify", questions });
    send(res, 200, {
      outcome: found.level,
      scenario: found.scenario.id,
      can: found.can,
      cannot: found.cannot,
      reading,
      goal: found.scenario.goalFromChoices(choices),
    });
  }

  /** Reads one typed rule in the open scenario's wording. */
  async function rule(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await ownJson(req, res, origin, ["text", "facts", "scenario"]);
    if (!body) return;
    const text = body["text"];
    if (typeof text !== "string" || !text.trim() || text.length > MAX_TEXT) return send(res, 400, { error: `send 1-${MAX_TEXT} characters of text` });
    const scenario = findScenario(body["scenario"]);
    if (!scenario) return send(res, 400, { error: "unknown or missing scenario" });
    const goodFact = (f: unknown): f is Fact =>
      typeof f === "object" && f !== null && /^[a-z][a-z0-9_.-]{0,79}$/.test(String((f as Fact).id)) && typeof (f as Fact).label === "string" && (f as Fact).label.length <= 120;
    const facts = body["facts"];
    if (!Array.isArray(facts) || facts.length > 40 || !facts.every(goodFact)) return send(res, 400, { error: "send the known facts" });
    if (config && !sentences(clientOf(req, behindProxy))) return send(res, 429, { error: "interpretation limit reached; try again later" });
    send(res, 200, await interpret(text.trim(), facts, config, scenario));
  }
  return { api, inference: config ? (req: IncomingMessage, res: ServerResponse) => inference(req, res, config) : null };
}
