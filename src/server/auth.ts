/** Staff sign-in for one organisation: an access code, then a short server-side session. */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const MIN_CODE_LENGTH = 12;
const SESSION_MS = 2 * 60 * 60 * 1000;
const WINDOW_MS = 60 * 1000;
const MAX_FAILURES = 5;
const digest = (text: string): Buffer => createHash("sha256").update(text).digest();

export class StaffAuth {
  private readonly expected: Buffer;
  private readonly sessions = new Map<string, number>();
  private readonly failures = new Map<string, { count: number; since: number }>();
  readonly cookieName: string;

  constructor(
    orgId: string,
    code: string,
    private readonly secure: boolean,
    private readonly now: () => number = Date.now,
  ) {
    if (code.length < MIN_CODE_LENGTH) throw new Error(`The staff code for ${orgId} must have at least ${MIN_CODE_LENGTH} characters`);
    this.expected = digest(code);
    // Cookies ignore ports, so the name carries the organisation. __Host- pins it to one host.
    this.cookieName = `${secure ? "__Host-" : ""}ks_staff_${orgId}`;
  }

  login(code: unknown, client: string): { cookie: string } | "wrong" | "throttled" {
    const time = this.now();
    let record = this.failures.get(client);
    if (!record || time - record.since > WINDOW_MS) record = { count: 0, since: time };
    if (record.count >= MAX_FAILURES) return "throttled";
    if (typeof code !== "string" || !timingSafeEqual(digest(code), this.expected)) {
      if (this.failures.size > 1000) this.failures.clear();
      this.failures.set(client, { count: record.count + 1, since: record.since });
      return "wrong";
    }
    this.failures.delete(client);
    for (const [token, expires] of this.sessions) if (expires <= time) this.sessions.delete(token);
    if (this.sessions.size >= 200) this.sessions.delete(this.sessions.keys().next().value as string);
    const token = randomBytes(32).toString("base64url");
    this.sessions.set(token, time + SESSION_MS);
    return { cookie: this.cookie(token, SESSION_MS / 1000) };
  }

  signedIn(header: string | undefined): boolean {
    const expires = this.sessions.get(this.token(header));
    return expires !== undefined && expires > this.now();
  }

  logout(header: string | undefined): string {
    this.sessions.delete(this.token(header));
    return this.cookie("", 0);
  }

  private token(header: string | undefined): string {
    const found = (header ?? "").split(";").map((part) => part.trim()).find((part) => part.startsWith(`${this.cookieName}=`));
    return found?.slice(this.cookieName.length + 1) ?? "";
  }

  private cookie(value: string, maxAge: number): string {
    return `${this.cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${this.secure ? "; Secure" : ""}`;
  }
}
