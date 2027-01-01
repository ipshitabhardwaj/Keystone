import type { IncomingMessage, ServerResponse } from "node:http";

export function send(res: ServerResponse, status: number, body: unknown, type = "application/json; charset=utf-8"): void {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

export async function readBody(req: IncomingMessage, limit = 200_000): Promise<string> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > limit) throw new Error("body too large");
  }
  return body;
}

/**
 * The only way a page may change anything: a JSON object, sent by a page of the same
 * origin, with no fields beyond the named ones. Answers the refusal itself and returns null.
 */
export async function ownJson(req: IncomingMessage, res: ServerResponse, origin: string, fields: string[]): Promise<Record<string, unknown> | null> {
  if (req.headers.origin !== origin) return send(res, 403, { error: "only this site's own pages may do that" }), null;
  if (req.headers["content-type"] !== "application/json") return send(res, 415, { error: "json required" }), null;
  let body: unknown;
  try {
    body = JSON.parse(await readBody(req, 10_000));
  } catch {
    return send(res, 400, { error: "the body must be a small JSON object" }), null;
  }
  if (typeof body !== "object" || body === null || Array.isArray(body) || Object.keys(body).some((key) => !fields.includes(key))) {
    return send(res, 400, { error: `expected a JSON object with only: ${fields.join(", ") || "no fields"}` }), null;
  }
  return body as Record<string, unknown>;
}

/** Behind a hosting proxy the caller's address is the last forwarded one. */
export function clientOf(req: IncomingMessage, behindProxy: boolean): string {
  const forwarded = behindProxy ? String(req.headers["x-forwarded-for"] ?? "").split(",").at(-1)?.trim() : "";
  return forwarded || req.socket.remoteAddress || "unknown";
}
