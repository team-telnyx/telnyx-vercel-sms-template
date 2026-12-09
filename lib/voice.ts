/**
 * Calls: who this app may dial, the words it says, and the state each call
 * carries between webhooks.
 *
 * Calling is on when TELNYX_CONNECTION_ID is set: the Call Control app that
 * places your number's calls, and answers them when calls go to your app.
 * TELNYX_CALLS_GO_TO says who answers incoming calls. Without either, the
 * page and routes look and work exactly like the SMS-only template.
 */

type Env = Record<string, string | undefined>;

/**
 * True when this deployment has a Call Control app for its number, so it can
 * place calls ("Call me back"). That works whatever answers incoming calls.
 */
export function voiceEnabled(env: Env = process.env): boolean {
  return Boolean(env.TELNYX_CONNECTION_ID?.trim());
}

/**
 * Who answers calls to your number. You choose it in the Telnyx dashboard;
 * the integration sets TELNYX_CALLS_GO_TO.
 *  - app: your code (app/api/telnyx/voice/route.ts) gets every call event.
 *  - assistant: your Telnyx AI assistant answers. Telnyx runs the call, no code.
 *  - forward: calls ring your phone.
 *  - nobody: callers hear busy.
 */
export type CallsGoTo = "app" | "assistant" | "forward" | "nobody";
const CALLS_GO_TO: readonly CallsGoTo[] = ["app", "assistant", "forward", "nobody"];

/**
 * TELNYX_CALLS_GO_TO, or "app" when it isn't set and the number has a Call
 * Control app (TELNYX_CONNECTION_ID). null: no calling at all, the SMS-only page.
 */
export function callsGoTo(env: Env = process.env): CallsGoTo | null {
  const set = env.TELNYX_CALLS_GO_TO?.trim().toLowerCase() as CallsGoTo | undefined;
  if (set && CALLS_GO_TO.includes(set)) return set;
  return voiceEnabled(env) ? "app" : null;
}

/**
 * The assistant a visitor may talk to from the browser, or null. Only when
 * calls go to the assistant and TELNYX_ASSISTANT_WEB_CALLS is "on": anyone
 * with the page open can start a call billed to your account. Telnyx must
 * allow web calls on the assistant too, or the browser can't log in.
 */
export function browserCallAssistantId(env: Env = process.env): string | null {
  const id = env.TELNYX_ASSISTANT_ID?.trim();
  if (!id || callsGoTo(env) !== "assistant") return null;
  return env.TELNYX_ASSISTANT_WEB_CALLS?.trim().toLowerCase() === "on" ? id : null;
}

/** Browser calls end after this long (the assistant has its own limit too). */
export const BROWSER_CALL_LIMIT_MS = 5 * 60_000;

/**
 * Where "Call me back" sends its call events when your app doesn't answer
 * incoming calls (calls go to the assistant, your phone or nobody). Then the
 * Call Control app points somewhere else, so each call says where to send its
 * events: TELNYX_VOICE_WEBHOOK_URL, else this project's production domain,
 * else the domain the request came to. null in "app" mode: the app's own
 * webhook is already this route.
 */
export function callbackWebhookUrl(requestUrl: string, env: Env = process.env): string | null {
  if (callsGoTo(env) === "app") return null;
  const set = env.TELNYX_VOICE_WEBHOOK_URL?.trim();
  if (set) return set;
  const prod = env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (prod) return `https://${prod}/api/telnyx/voice`;
  return new URL("/api/telnyx/voice", requestUrl).toString();
}

/** US and Canadian numbers in E.164 (the North American Numbering Plan): +1, then ten digits. */
export const NANP_E164 = /^\+1[2-9]\d{2}[2-9]\d{6}$/;

/**
 * +1 area codes outside the US and Canada (the Caribbean and Atlantic
 * islands). They look like US numbers but are billed as international calls
 * and are a common target for toll fraud, so this app never dials them.
 */
const NON_US_CA_AREA_CODES = new Set([
  "242", "246", "264", "268", "284", "345", "441", "473", "649", "658", "664",
  "721", "758", "767", "784", "809", "829", "849", "868", "869", "876",
]);

/** 911 and 933 (the 911 test line) and the other N11 service codes (211 to 911). */
const SERVICE_CODE = /^(?:[2-9]11|933)$/;

/**
 * True for anything this app must never dial: 911, 933, the N11 service
 * codes (211, 311, 411, 511, 611, 711, 811, 911), with or without +1, and
 * any ten-digit number whose area code or exchange is an N11 code.
 */
export function isServiceCode(raw: string): boolean {
  let digits = raw.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  if (digits.length === 4 && digits.startsWith("1")) digits = digits.slice(1);
  if (SERVICE_CODE.test(digits)) return true;
  if (digits.length === 10) return SERVICE_CODE.test(digits.slice(0, 3)) || SERVICE_CODE.test(digits.slice(3, 6));
  return false;
}

/**
 * Why this app won't call `to`, or null when it may. Only US and Canadian
 * numbers, never a service code.
 */
export function callRefusal(to: string): string | null {
  if (isServiceCode(to)) return "This app never calls 911, 933 or other N11 service numbers.";
  if (!NANP_E164.test(to) || NON_US_CA_AREA_CODES.has(to.slice(2, 5))) {
    return "Enter a US or Canadian number in E.164 format, for example +14155550123. This app only calls the US and Canada.";
  }
  return null;
}

/** What each call carries in `client_state`: Telnyx sends it back with every event. */
export type CallState = {
  /** in: someone called your number. out: "Call me back" from the page. */
  dir: "in" | "out";
  /** Where the call is in the flow. */
  step: "answering" | "gathering" | "summary";
};

export function encodeState(state: CallState): string {
  return Buffer.from(JSON.stringify(state)).toString("base64");
}

export function decodeState(clientState: unknown): CallState | null {
  if (typeof clientState !== "string" || !clientState) return null;
  try {
    const s = JSON.parse(Buffer.from(clientState, "base64").toString("utf8")) as Partial<CallState>;
    if ((s.dir === "in" || s.dir === "out") && typeof s.step === "string") return s as CallState;
  } catch {
    // Not ours.
  }
  return null;
}

/** The voice for both the AI and the summary. Any Telnyx, AWS Polly or Azure voice works. */
export const VOICE = "AWS.Polly.Joanna-Neural";

export const GREETING = {
  in: "Hi, this is your Vercel app. What can I help with?",
  out: "Hi, this is your Vercel app calling you back. What can I help with?",
} as const;

/**
 * What the Telnyx AI collects during the call, as a JSON Schema. Telnyx runs
 * the conversation and posts the answers in `call.ai_gather.ended`. Add your
 * own fields here.
 *
 * The page's 4-digit code isn't a field: a caller who keys it in first would
 * otherwise "answer" with it and the AI would end the call. The route reads
 * the code from the transcript instead (codesFromTranscript).
 */
export const GATHER_PARAMETERS = {
  type: "object",
  properties: {
    name: { type: "string", description: "The caller's first name, as they said it." },
    reason: { type: "string", description: "Why they are calling, in one short sentence, in their words." },
  },
  required: ["name", "reason"],
};

/**
 * The AI's system instructions for the gather (`assistant.instructions`):
 * keyed or spoken page codes are acknowledged and the conversation goes on.
 */
export const GATHER_INSTRUCTIONS = [
  "You answer phone calls for a demo web app. Find out the caller's first name and why they are calling, then finish.",
  "The web page shows a 4-digit code. If the caller keys in or says 4 digits (for example \"1154\" or \"my code is 1 1 5 4\"), that is the page code: it is not their name and not their reason.",
  "When that happens, reply only \"Thanks, you're linked to the page.\" and then ask how you can help, or ask for whatever you still need.",
  "Never end the conversation because of a code, and never use a code, \"unknown\" or a guess as the name or the reason: ask again instead.",
].join(" ");

/** The 4-digit code a caller keys in or says to link their phone to the page. */
export const CALL_CODE = /^\d{4}$/;

/**
 * A whole user turn that is just the code: 4 digits with optional spaces or
 * dashes, optionally after "code", "my code is" or "the code is", and an
 * optional final full stop.
 */
const CODE_TURN = /^(?:(?:(?:my|the|page)\s+)?code(?:\s+is)?[\s,:]*)?\d(?:[\s-]*\d){3}[.!]?$/i;

/**
 * Codes the caller keyed or said, from the AI's transcript, newest first.
 * Telnyx's AI hears keyed digits too and records them as one user message
 * ("9063"), so this pairs even when separate digit webhooks race.
 */
export function codesFromTranscript(history: { role?: string; content?: string }[] | undefined): string[] {
  const codes: string[] = [];
  for (const m of [...(history ?? [])].reverse()) {
    if (m.role !== "user" || typeof m.content !== "string") continue;
    const t = m.content.trim();
    if (!CODE_TURN.test(t)) continue;
    const code = t.replace(/\D/g, "");
    if (!codes.includes(code)) codes.push(code);
  }
  return codes;
}

/** What the AI gathered, cleaned up for the page. */
export type CallResult = { name?: string; reason?: string };

export function readResult(result: unknown): CallResult & { code?: string } {
  const r = (result && typeof result === "object" ? result : {}) as Record<string, unknown>;
  const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
  const code = str(r.code, 12)?.replace(/\D/g, "");
  return {
    name: str(r.name, 40),
    reason: str(r.reason, 160),
    ...(code && CALL_CODE.test(code) ? { code } : {}),
  };
}

/** The short summary the call speaks before it hangs up. */
export function summary(r: CallResult): string {
  const thanks = r.name ? `Thanks, ${r.name}.` : "Thanks.";
  const noted = r.reason ? ` I've noted: ${r.reason}.` : "";
  return `${thanks}${noted} You'll see this on the web page now. Goodbye.`;
}
