/**
 * A scripted stand-in for the AI model, so the demo runs with no key. It only chooses
 * which tool to call next: the planner first, then the organisations the planner named.
 * It never sees or decides feasibility. The agents, consent cards, cross-origin bridge
 * and actions that it drives are the real runtime.
 */
import { scenarioOf } from "../scenarios/index.js";

interface Message {
  role: string;
  content?: unknown;
  name?: string;
}

export function scriptedCompletion(body: string): string {
  const { messages, tools = [] } = JSON.parse(body) as { messages: Message[]; tools?: { function: { name: string } }[] };
  const lastUser = messages.map((m) => m.role).lastIndexOf("user");
  const request = String(messages[lastUser]?.content ?? "");
  const names = tools.map((t) => t.function.name);
  const results = messages.slice(lastUser + 1).filter((m) => m.role === "tool");
  const done = new Set(results.map((m) => m.name));
  const permit = /permit ([a-z]+)\.([a-z0-9-]+)/.exec(request);

  let name: string | undefined;
  let args: Record<string, string> = {};
  if (names.includes("website_get_rules")) {
    if (permit) {
      name = "website_request_exception";
      args = { permitId: `${permit[1]}.${permit[2]}`, summary: "Someone asks for this permit." };
    } else name = "website_get_rules";
  } else if (names.includes("website_plan_discovery")) {
    if (permit) {
      name = names.find((n) => n === permit[1]);
      const purpose = scenarioOf(permit[1] as string)?.requestPurpose ?? "for the resident's goal";
      args = { request: `Request permit ${permit[1]}.${permit[2]} ${purpose}.` };
    } else {
      const plan = results.find((m) => m.name === "website_plan_discovery");
      if (!plan) name = "website_plan_discovery";
      else {
        const listed = /READ_NEXT=([a-z,]*)/.exec(typeof plan.content === "string" ? plan.content : JSON.stringify(plan.content))?.[1] ?? "";
        name = listed.split(",").find((n) => names.includes(n) && !done.has(n));
        args = { request: "Read your published rules and permits." };
        if (!name && names.includes("goal_analyst")) {
          name = "goal_analyst";
          args = { request: "Run the solver on the visitor's goal." };
        }
      }
    }
  } else if (names.includes("website_evaluate_goal")) {
    name = "website_evaluate_goal";
  }

  const delta =
    name && !done.has(name)
      ? { tool_calls: [{ index: 0, id: `call-${name}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }
      : { content: "Done." };
  const chunk = { model: "keystone-scripted-router", choices: [{ index: 0, delta, finish_reason: "tool_calls" in delta ? "tool_calls" : "stop" }] };
  return `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`;
}
