/**
 * One icon for each state and kind of thing, so none of them relies on colour alone.
 * Drawn on a 16-unit grid with a single stroke weight. Always paired with words.
 */
const NS = "http://www.w3.org/2000/svg";

const PATHS = {
  // kinds of thing
  organisation: "M2.5 14h11M4 14V6.5l4-3 4 3V14M6.5 14v-3.5h3V14",
  rule: "M4 2.5h5.5L12 5v8.5H4zM9.5 2.5V5H12M6 8h4M6 10.5h4",
  permission: "M4 7.5h8v6H4zM5.5 7.5v-2a2.5 2.5 0 0 1 5 0v2M8 10v1.5",
  goal: "M4 14V2.5M4 3h8l-2 2.75L12 8.5H4",
  // states
  open: "M8 1.75a6.25 6.25 0 1 0 0 12.5 6.25 6.25 0 0 0 0-12.5zM5 8.2l2 2 4-4.2",
  needs_permission: "M4 7.5h8v6H4zM5.5 7.5v-2a2.5 2.5 0 0 1 5 0v2M8 10v1.5",
  closed: "M8 1.75a6.25 6.25 0 1 0 0 12.5 6.25 6.25 0 0 0 0-12.5zM3.6 3.6l8.8 8.8",
  uncertain: "M6 6a2 2 0 1 1 2.8 1.85C8.25 8.1 8 8.5 8 9.25M8 11.6v.1M8 1.75a6.25 6.25 0 1 0 0 12.5 6.25 6.25 0 0 0 0-12.5z",
  depends: "M8 14V9M8 9 4 5M8 9l4-4M4 8V5h3M12 8V5H9",
  unread: "M3 8h.1M5.5 8h.1M8 8h.1M10.5 8h.1M13 8h.1",
  pending: "M8 1.75a6.25 6.25 0 1 0 0 12.5 6.25 6.25 0 0 0 0-12.5zM8 4.5V8l2.5 1.6",
  approved: "M8 1.5 13.5 4v4c0 3.3-2.3 5.4-5.5 6.5C4.8 13.4 2.5 11.3 2.5 8V4zM5.5 8l1.8 1.8L10.8 6",
  stale: "M13.5 8a5.5 5.5 0 0 1-9.6 3.65M2.5 8a5.5 5.5 0 0 1 9.6-3.65M12.3 1.8v2.7H9.6M3.7 14.2v-2.7h2.7",
  rejected: "M8 1.75a6.25 6.25 0 1 0 0 12.5 6.25 6.25 0 0 0 0-12.5zM5.5 5.5l5 5M10.5 5.5l-5 5",
  unavailable: "M2 2l12 12M6 3.5 8 2l5.5 4.5M3.5 6 2.5 7M4 8v6h8v-2",
  contacting: "M2.5 8h9M8 4.5 11.5 8 8 11.5M14 3v10",
  consent: "M8 1.75a6.25 6.25 0 1 0 0 12.5 6.25 6.25 0 0 0 0-12.5zM8 4.5v4M8 11.2v.1",
} as const;

export type IconName = keyof typeof PATHS;

export function icon(name: IconName, size = 16): SVGSVGElement {
  const svg = document.createElementNS(NS, "svg");
  for (const [key, value] of Object.entries({ viewBox: "0 0 16 16", width: size, height: size, class: `icon icon-${name}`, "aria-hidden": "true", focusable: "false" })) svg.setAttribute(key, String(value));
  const path = document.createElementNS(NS, "path");
  path.setAttribute("d", PATHS[name]);
  svg.append(path);
  return svg;
}
