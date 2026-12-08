/**
 * The numbers that keep the demo cheap and safe on a public URL.
 * Change them here; nothing else hard-codes them.
 */

/** Texts the page may send to one paired phone in a rolling window. */
export const PER_NUMBER_SENDS = 3;
export const PER_NUMBER_WINDOW_MS = 10 * 60_000;

/** PONG replies to one phone in the same window, so texting PING in a loop can't run up the bill. */
export const PER_SENDER_PONGS = 3;

/**
 * Texts this deployment may send per UTC day: the page's sends, password
 * sends and PONG replies together. Override with DAILY_SEND_LIMIT.
 */
export function dailySends(): number {
  return Number(process.env.DAILY_SEND_LIMIT) || 25;
}

/** Calls the page may place to one phone in the same window ("Call me back"). */
export const PER_NUMBER_CALLS = 3;

/**
 * Calls this deployment may place per UTC day: "Call me back" in both modes.
 * Override with DAILY_CALL_LIMIT. Incoming calls aren't capped here.
 */
export function dailyCalls(): number {
  return Number(process.env.DAILY_CALL_LIMIT) || 10;
}

/** The longest call this app places, in seconds. Telnyx hangs up after it. */
export const CALL_TIME_LIMIT_S = 300;

/**
 * Different wrong codes a call may key or say before it stops trying to pair.
 * Each keyed digit can offer a few 4-digit runs (see addDigit), so this is a
 * little above 3; the per-phone call limit still caps guessing.
 */
export const CALL_CODE_ATTEMPTS = 5;

/** Password attempts per IP address in the same window. */
export const PASSWORD_ATTEMPTS = 10;

/** New browser sessions (pairing codes) per IP address in the same window. */
export const SESSIONS_PER_IP = 20;

/** The counter key for today's sends (UTC). */
export const dayKey = () => `rl:day:${new Date().toISOString().slice(0, 10).replace(/-/g, "")}`;

/** The counter key for today's calls (UTC). Separate from texts. */
export const callDayKey = () => `${dayKey()}:call`;

/** The counter key for `what` in the current 10-minute window. */
export const windowKey = (what: string) => `rl:${what}:${Math.floor(Date.now() / PER_NUMBER_WINDOW_MS)}`;

/** How long window and day counters are kept, in seconds. */
export const WINDOW_TTL_S = PER_NUMBER_WINDOW_MS / 1000 + 60;
export const DAY_TTL_S = 24 * 60 * 60 + 2 * 3600;

/** One SMS segment. */
export const MAX_TEXT = 160;

/** How many messages the live feed keeps. */
export const FEED_MAX = 20;

/** How long a pairing code stays valid, in seconds. */
export const PAIR_TTL_S = 15 * 60;

/** How long messages, sessions and statuses are kept, in seconds. */
export const DAY_S = 24 * 60 * 60;

/** How long an opt-out is remembered locally, in seconds. Telnyx keeps its own, permanent block. */
export const OPT_OUT_TTL_S = 30 * DAY_S;

/** Wait this long for a delivery receipt before asking Telnyx for the status directly. */
export function receiptGraceMs(): number {
  const raw = process.env.RECEIPT_GRACE_MS;
  const v = raw ? Number(raw) : NaN;
  return Number.isFinite(v) && v >= 0 ? v : 15_000;
}
