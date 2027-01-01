/** One option drawn as a chain: what you want, what each rule then requires, and what stops it. */
import type { Permit, Rule } from "../core/contract.js";
import type { Option } from "../core/solver.js";
import { icon, type IconName } from "./icons.js";

export interface GraphContext {
  label(fact: string): string;
  rule(id: string): Rule | undefined;
  org(id: string): string;
  granted: Set<string>;
  grantFacts: Set<string>;
  /** Permissions not yet given that would grant a fact or lift a rule. */
  permitsFor(target: string): Permit[];
  /** True on a small screen: draw the chain downwards instead of across. */
  narrow: boolean;
  /** True for facts about the person rather than things they choose to do. */
  aboutYou(fact: string): boolean;
  onRule(ruleId: string): void;
}

type State = "want" | "plain" | "blocked" | "granted" | "pending" | "stale" | "unsettled" | "unread";

interface Node {
  id: string;
  depth: number;
  title: string;
  sub: string;
  state: State;
  rule?: string;
}

const ICON: Record<State, IconName> = {
  want: "goal",
  plain: "rule",
  blocked: "needs_permission",
  granted: "approved",
  pending: "pending",
  stale: "stale",
  unsettled: "uncertain",
  unread: "unread",
};

const NS = "http://www.w3.org/2000/svg";
const W = 268;
const H = 66;
const GAP_X = 44;
const GAP_Y = 14;
const HEADER = 30;

function svg(tag: string, attributes: Record<string, string | number>, text = ""): SVGElement {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  node.textContent = text;
  return node;
}

const short = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** At most two lines, broken between words. */
function wrap(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const cut = text.lastIndexOf(" ", max);
  const at = cut > 0 ? cut : max;
  return [text.slice(0, at), short(text.slice(at).trim(), max)];
}

interface Place {
  x: number;
  y: number;
  w: number;
}

export function drawGraph(option: Option, context: GraphContext): HTMLElement {
  const nodes = new Map<string, Node>();
  const edges: [string, string][] = [];
  const route = option.route;
  for (const fact of route.wants) nodes.set(fact, { id: fact, depth: 0, title: context.label(fact), sub: context.aboutYou(fact) ? "true about you" : "you want this", state: "want" });

  /** What has happened to the request for something not yet granted. */
  const progress = (target: string, owner: string): { state: State; sub: string } => {
    const permits = context.permitsFor(target);
    if (permits.some((p) => p.status === "pending")) return { state: "pending", sub: `approval pending · ${owner}` };
    if (permits.some((p) => p.status === "stale")) return { state: "stale", sub: `approval out of date · ${owner}` };
    return { state: "blocked", sub: `permission required · ${owner}` };
  };

  for (const d of route.derivations) {
    const rule = context.rule(d.because);
    const depth = Math.max(0, ...d.from.map((f) => nodes.get(f)?.depth ?? 0)) + 1;
    const owner = rule ? context.org(rule.owner) : "";
    const isGrant = context.grantFacts.has(d.fact);
    const unread = option.missing.some((o) => d.fact.startsWith(`${o}.`));
    const shown = unread
      ? { state: "unread" as const, sub: "its owner has not been read" }
      : !isGrant
        ? { state: "plain" as const, sub: `required by ${owner}` }
        : context.granted.has(d.fact)
          ? { state: "granted" as const, sub: `approved · ${owner}` }
          : progress(d.fact, owner);
    nodes.set(d.fact, { id: d.fact, depth, title: context.label(d.fact), ...shown, rule: d.because });
    for (const from of d.from) if (nodes.has(from)) edges.push([from, d.fact]);
  }
  for (const blocker of route.blockers) {
    if (blocker.kind !== "forbidden") continue;
    const rule = context.rule(blocker.ruleId);
    if (!rule) continue;
    const from = blocker.facts.filter((f) => nodes.has(f));
    const depth = Math.max(0, ...from.map((f) => nodes.get(f)?.depth ?? 0)) + 1;
    const state = rule.certainty === "unsettled" ? "unsettled" : "blocked";
    const kind = rule.certainty === "unsettled" ? "rule under review" : rule.waivable ? "blocks you, exception possible" : "blocks you, no exception";
    nodes.set(rule.id, { id: rule.id, depth, title: rule.title, sub: `${kind} · ${context.org(rule.owner)}`, state, rule: rule.id });
    for (const f of from) edges.push([f, rule.id]);
  }

  // What has to be in place before an owner can even be asked: the permission chain.
  const open: State[] = ["blocked", "pending", "stale", "unsettled"];
  const queue = [...nodes.values()].filter((n) => open.includes(n.state));
  for (let node = queue.shift(); node; node = queue.shift()) {
    for (const permit of context.permitsFor(node.id)) {
      for (const fact of permit.prerequisites) {
        if (!nodes.has(fact)) {
          const held = context.granted.has(fact);
          const added: Node = { id: fact, depth: node.depth + 1, title: context.label(fact), sub: `needed before “${permit.title}”`, state: held ? "granted" : "blocked" };
          nodes.set(fact, added);
          if (!held) queue.push(added);
        }
        if (!edges.some(([a, b]) => a === node?.id && b === fact)) edges.push([node.id, fact]);
      }
    }
  }

  const at = new Map<string, Place>();
  const extras: SVGElement[] = [];
  let width = 0;
  let height = 0;
  if (context.narrow) {
    // An outline: each thing sits under, and indented from, what first asked for it.
    const order: { id: string; level: number }[] = [];
    const seen = new Set<string>();
    const visit = (id: string, level: number): void => {
      if (seen.has(id)) return;
      seen.add(id);
      order.push({ id, level });
      for (const [from, to] of edges) if (from === id) visit(to, level + 1);
    };
    for (const fact of route.wants) visit(fact, 0);
    for (const id of nodes.keys()) visit(id, 0);
    const indent = 22;
    width = 340;
    order.forEach(({ id, level }, i) => {
      const x = 4 + Math.min(level, 4) * indent;
      at.set(id, { x, y: 4 + i * (H + GAP_Y), w: width - x - 18 });
    });
    height = order.length * (H + GAP_Y) - GAP_Y + 8;
  } else {
    const columns = new Map<number, Node[]>();
    for (const node of nodes.values()) columns.set(node.depth, [...(columns.get(node.depth) ?? []), node]);
    const rows = Math.max(1, ...[...columns.values()].map((c) => c.length));
    width = columns.size * (W + GAP_X) - GAP_X + 24;
    height = HEADER + rows * (H + GAP_Y) - GAP_Y + 12;
    [...columns.keys()].sort((a, b) => a - b).forEach((depth, column) => {
      // Put each box near what it follows from, so fewer lines cross.
      const height = (id: string): number => {
        const above = edges.filter(([, to]) => to === id).map(([from]) => at.get(from)?.y).filter((y): y is number => y !== undefined);
        return above.length ? above.reduce((a, b) => a + b, 0) / above.length : 0;
      };
      const list = [...(columns.get(depth) as Node[])].sort((a, b) => height(a.id) - height(b.id));
      const x = 12 + column * (W + GAP_X);
      list.forEach((node, i) => at.set(node.id, { x, y: HEADER + i * (H + GAP_Y), w: W }));
      extras.push(svg("text", { x, y: 16, class: "column" }, column === 0 ? "You start with" : column === 1 ? "which requires" : "which in turn requires"));
    });
  }

  const root = svg("svg", { viewBox: `0 0 ${width} ${height}`, width, height, role: "group", "aria-label": `What ${route.wants.map(context.label).join(" and ")} depends on` });
  root.append(...extras);
  const lines = edges.map(([from, to]) => {
    const a = at.get(from) as Place;
    const b = at.get(to) as Place;
    let d: string;
    if (context.narrow) {
      // Down the left for the parent it sits under; around the right for any other.
      d = b.x > a.x && b.y > a.y ? `M${a.x + 11},${a.y + H} V${b.y + H / 2} H${b.x}` : `M${a.x + a.w},${a.y + H / 2} C${width},${a.y + H / 2} ${width},${b.y + H / 2} ${b.x + b.w},${b.y + H / 2}`;
    } else {
      const mid = (a.x + a.w + b.x) / 2;
      d = `M${a.x + a.w},${a.y + H / 2} C${mid},${a.y + H / 2} ${mid},${b.y + H / 2} ${b.x},${b.y + H / 2}`;
    }
    const line = svg("path", { d, class: "edge" });
    line.dataset["from"] = from;
    line.dataset["to"] = to;
    root.append(line);
    return line;
  });
  // Pointing at a node lights up everything it follows from and leads to.
  const trace = (start: string | null): void => {
    const chain = new Set<string>(start ? [start] : []);
    for (const [step, far] of [[0, 1], [1, 0]] as const) {
      let frontier = start ? [start] : [];
      while (frontier.length) {
        frontier = edges.filter((e) => frontier.includes(e[step])).map((e) => e[far]).filter((id) => !chain.has(id));
        for (const id of frontier) chain.add(id);
      }
    }
    for (const line of lines) line.classList.toggle("lit", chain.has(line.dataset["from"] as string) && chain.has(line.dataset["to"] as string));
  };
  for (const node of nodes.values()) {
    const { x, y, w } = at.get(node.id) as Place;
    const group = svg("g", { class: `node ${node.state}`, transform: `translate(${x},${y})`, tabindex: 0 });
    group.append(svg("title", {}, `${node.title}\n${node.sub}`), svg("rect", { width: w, height: H, rx: 3 }));
    const mark = icon(ICON[node.state]);
    mark.setAttribute("x", "12");
    mark.setAttribute("y", "14");
    group.append(mark);
    const title = wrap(node.title, Math.floor((w - 44) / 7));
    title.forEach((line, i) => group.append(svg("text", { x: 36, y: 26 + i * 16 }, line)));
    group.append(svg("text", { x: 36, y: 56, class: "sub" }, short(node.sub, Math.floor((w - 40) / 5.3))));
    group.addEventListener("mouseenter", () => trace(node.id));
    group.addEventListener("mouseleave", () => trace(null));
    group.addEventListener("focus", () => trace(node.id));
    const rule = node.rule;
    if (rule) {
      group.setAttribute("role", "button");
      group.addEventListener("click", () => context.onRule(rule));
      group.addEventListener("keydown", (event) => {
        const key = (event as KeyboardEvent).key;
        if (key !== "Enter" && key !== " ") return;
        event.preventDefault();
        context.onRule(rule);
      });
    }
    root.append(group);
  }
  const wrapper = document.createElement("div");
  wrapper.className = "graph";
  wrapper.append(root);
  return wrapper;
}
