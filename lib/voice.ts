/**
 * Calls: who this app may dial, the words it says, and the state each call
 * carries between webhooks.
 *
 * Calling is on when TELNYX_CONNECTION_ID is set: the Call Control app that
 * answers and places your number's calls. Without it, the page and routes
 * look and work exactly like the SMS-only template.
 */

/** True when this deployment has a Call Control app for its number. */
export function voiceEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.TELNYX_CONNECTION_ID?.trim());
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
 */
export const GATHER_PARAMETERS = {
  type: "object",
  properties: {
    name: { type: "string", description: "The caller's first name." },
    reason: { type: "string", description: "Why they are calling, in one short sentence." },
    code: {
      type: "string",
      description: "Only if the caller reads out a 4-digit code from the web page: those 4 digits, no spaces.",
    },
  },
  required: ["name", "reason"],
};

/** The 4-digit code a caller keys in or says to link their phone to the page. */
export const CALL_CODE = /^\d{4}$/;

/** A whole user turn that is just 4 digits, with optional spaces, dashes or a final full stop. */
const CODE_TURN = /^\d(?:[\s-]*\d){3}[.!]?$/;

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
