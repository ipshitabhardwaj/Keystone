/** Types for the parts of the vendored runtime that Keystone uses. */
export interface ConsentInfo { peerOrigin: string; peerLabel?: string; requestText: string }
export interface Receipt { status: "succeeded" | "unknown" | "not_started"; result?: unknown; error?: string }
export interface PlannedAction { entry: { name: string; base: string }; args: Record<string, unknown> }
export interface TraceDetail { type?: string; kind?: string; phase?: string; status?: string; error?: string; peerOrigin?: string; origin?: string }
export class Engine {
  constructor(options: { originUrl: string });
  onConsent: ((info: ConsentInfo) => Promise<"allow" | "always" | "decline">) | null;
  actions: { execute(plan: PlannedAction[], confirm: unknown, invocationId: string): Promise<Receipt[] | null> };
  trace: EventTarget;
  loadTop(): Promise<unknown>;
  run(text: string): Promise<string>;
}
