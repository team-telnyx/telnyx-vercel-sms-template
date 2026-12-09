/**
 * Telnyx helpers for this template, built on the official `telnyx` SDK:
 * send an SMS, control calls, and verify the Ed25519 signature Telnyx puts on
 * every webhook.
 *
 * No long-lived API key is stored in the project. With
 * TELNYX_SERVICE_ACCOUNT_ID set, the deployment's own Vercel OIDC token,
 * addressed to the number's Telnyx service account, is the bearer token:
 * Telnyx accepts it from the projects connected to the number. Otherwise it
 * is exchanged at TELNYX_TOKEN_URL for a short-lived Telnyx token (about an
 * hour). Either way the token can only send and read messages and control
 * calls on this account.
 */
import crypto from "node:crypto";
import { getVercelOidcToken } from "@vercel/oidc";
import Telnyx, { APIError } from "telnyx";

/** US numbers in E.164: +1 then ten digits. Your messaging profile only allows US destinations. */
export const US_E164 = /^\+1[2-9]\d{2}[2-9]\d{6}$/;

/** An error worth showing to the person sending: what Telnyx said, plus a hint when we know one. */
export class TelnyxError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
    public readonly title?: string,
    public readonly detail?: string,
  ) {
    super(message);
  }
}

/**
 * A client per call, so it always picks up the current environment variables.
 * No automatic retries: a retried send could deliver the same text twice, and
 * the inbound webhook has to answer Telnyx within 2 seconds.
 */
function telnyxClient(apiKey: string | null = null) {
  return new Telnyx({ apiKey, publicKey: process.env.TELNYX_PUBLIC_KEY?.trim() || null, maxRetries: 0 });
}

/** Renew the cached token this long before it expires. */
const REFRESH_BEFORE_MS = 5 * 60 * 1000;

/** The Vercel OIDC token is exchanged for one addressed to Telnyx only. */
const AUDIENCE = "https://vercel.telnyx.com";

let cached: { token: string; expiresAt: number } | null = null;
let inFlight: Promise<string> | null = null;

/** The audience Telnyx accepts a Vercel OIDC token with, for one service account. */
export function telnyxAudience(serviceAccountId: string): string {
  return `https://api.telnyx.com/v2/iam/service_accounts/${serviceAccountId}`;
}

/**
 * Where the bearer token comes from, in order of preference:
 * - direct: this deployment's Vercel OIDC token for TELNYX_SERVICE_ACCOUNT_ID
 * - key: TELNYX_API_KEY, if the project still has one (numbers added before
 *   the switch to OIDC)
 * - exchange: a short-lived token from TELNYX_TOKEN_URL
 */
type Source = "direct" | "key" | "exchange";

/** After Telnyx refuses the direct token, use the next source for this long. */
const DIRECT_RETRY_MS = 10 * 60 * 1000;
let directRefusedUntil = 0;

/** Tests only: forget the cached token. */
export function resetTelnyxTokenForTests() {
  cached = null;
  inFlight = null;
  directRefusedUntil = 0;
}

/** True when any variable this file can send with is set: Telnyx has been added to the project. */
export function hasTelnyxCredential(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.TELNYX_SERVICE_ACCOUNT_ID?.trim() || env.TELNYX_TOKEN_URL?.trim() || env.TELNYX_API_KEY?.trim());
}

function sources(): Source[] {
  const list: Source[] = [];
  if (process.env.TELNYX_SERVICE_ACCOUNT_ID?.trim() && directRefusedUntil <= Date.now()) list.push("direct");
  if (process.env.TELNYX_API_KEY?.trim()) list.push("key");
  // With nothing else set, the exchange says what to do.
  if (process.env.TELNYX_TOKEN_URL?.trim() || !list.length) list.push("exchange");
  return list;
}

async function tokenFrom(source: Source): Promise<string> {
  if (source === "key") return process.env.TELNYX_API_KEY?.trim() as string;
  if (source === "direct") return directToken();
  if (cached && cached.expiresAt - REFRESH_BEFORE_MS > Date.now()) return cached.token;
  inFlight ??= fetchTelnyxToken().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/** @vercel/oidc caches the token per audience and renews it before it expires. */
async function directToken(): Promise<string> {
  const id = process.env.TELNYX_SERVICE_ACCOUNT_ID?.trim() as string;
  try {
    return await getVercelOidcToken({ audience: telnyxAudience(id) });
  } catch {
    throw new TelnyxError(
      "No Vercel OIDC token is available. Vercel provides one to every deployment; locally, run `vercel env pull .env.local` to get VERCEL_OIDC_TOKEN.",
      500,
    );
  }
}

/**
 * The bearer token for Telnyx API calls, from the first source that gives
 * one (see Source). The exchanged token is cached in memory and renewed 5
 * minutes before it expires; concurrent callers share one request.
 */
export async function getTelnyxToken(): Promise<string> {
  return (await firstToken(sources())).token;
}

async function firstToken(list: Source[]): Promise<{ source: Source; token: string; rest: Source[] }> {
  for (let i = 0; i < list.length; i++) {
    try {
      return { source: list[i], token: await tokenFrom(list[i]), rest: list.slice(i + 1) };
    } catch (err) {
      if (i === list.length - 1) throw err;
    }
  }
  throw new TelnyxError("No Telnyx credential is available.", 500);
}

type TokenReply = { token?: string; expiresAt?: string; error?: { code?: string; message?: string } };

async function fetchTelnyxToken(): Promise<string> {
  const url = process.env.TELNYX_TOKEN_URL?.trim();
  if (!url) {
    throw new TelnyxError(
      "TELNYX_TOKEN_URL isn't set. Connect your Telnyx phone number to this project in Vercel and redeploy.",
      500,
    );
  }
  let oidc: string;
  try {
    oidc = await getVercelOidcToken({ audience: AUDIENCE });
  } catch {
    throw new TelnyxError(
      "No Vercel OIDC token is available. Vercel provides one to every deployment; locally, run `vercel env pull .env.local` to get VERCEL_OIDC_TOKEN.",
      500,
    );
  }
  const phoneNumber = process.env.TELNYX_PHONE_NUMBER?.trim();
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${oidc}`, "Content-Type": "application/json" },
    body: JSON.stringify(phoneNumber ? { phoneNumber } : {}),
  });
  const body = (await res.json().catch(() => null)) as TokenReply | null;
  if (!res.ok) {
    const code = body?.error?.code;
    const message = body?.error?.message ?? `HTTP ${res.status}`;
    throw new TelnyxError(`Telnyx token ${res.status}${code ? ` (${code})` : ""}: ${message}`, res.status, code);
  }
  const expiresAt = body?.expiresAt ? Date.parse(body.expiresAt) : Number.NaN;
  if (!body?.token || !Number.isFinite(expiresAt)) {
    throw new TelnyxError("Telnyx token: the response had no token", 502);
  }
  cached = { token: body.token, expiresAt };
  return body.token;
}

const isUnauthorized = (err: unknown) => err instanceof APIError && err.status === 401;

/**
 * Run a Telnyx call with the current token. A 401 means Telnyx refused the
 * request, so nothing was sent twice:
 * - direct: Telnyx doesn't accept this project's token yet (just connected,
 *   or an environment the number isn't connected for). Use the next source,
 *   and skip direct for 10 minutes.
 * - exchange: the short-lived token can be revoked early (a rotation in
 *   Vercel): drop it, exchange again once and retry once.
 * - key: a TELNYX_API_KEY is never retried.
 */
async function withTelnyxToken<T>(call: (token: string) => Promise<T>): Promise<T> {
  let { source, token, rest } = await firstToken(sources());
  if (source === "direct") {
    try {
      return await call(token);
    } catch (err) {
      if (!isUnauthorized(err) || !rest.length) throw err;
      directRefusedUntil = Date.now() + DIRECT_RETRY_MS;
      // If the fallback fails too, its error is the one to show: the exchange
      // says why (for example 403 not_connected), the direct 401 doesn't.
      ({ source, token } = await firstToken(rest));
    }
  }
  try {
    return await call(token);
  } catch (err) {
    if (source !== "exchange" || !isUnauthorized(err)) throw err;
    if (cached?.token === token) cached = null;
    return call(await tokenFrom("exchange"));
  }
}

export async function sendSms(to: string, text: string) {
  const from = process.env.TELNYX_PHONE_NUMBER;
  if (!from) {
    throw new TelnyxError(
      "TELNYX_PHONE_NUMBER isn't set. Connect your Telnyx phone number to this project in Vercel and redeploy.",
      500,
    );
  }
  try {
    const res = await withTelnyxToken((key) => telnyxClient(key).messages.send({
      from,
      to,
      text,
      // No messaging_profile_id: Telnyx picks the profile from `from`.
    }));
    if (!res.data) throw new TelnyxError("Telnyx 200: the response had no message data", 502);
    return res.data;
  } catch (err) {
    throw toTelnyxError(err);
  }
}

/**
 * Look up a message's current status (`GET /v2/messages/{id}`). The page uses
 * it when a delivery receipt is late.
 */
export async function getMessageStatus(id: string) {
  try {
    const res = await withTelnyxToken((key) => telnyxClient(key).messages.retrieve(id));
    const data = res.data as
      | { to?: { status?: string }[]; errors?: { code?: string; title?: string; detail?: string }[] }
      | undefined;
    return { status: data?.to?.[0]?.status, errors: data?.errors };
  } catch (err) {
    throw toTelnyxError(err);
  }
}

/**
 * Run a Call Control command (answer, gather_using_ai, speak, hangup...)
 * with the same short-lived token as texts: no API key. Await it: Vercel
 * stops the function once the response is sent, so a command that isn't
 * awaited may never reach Telnyx.
 *
 *   await callControl((t) => t.calls.actions.answer(callControlId, {}));
 */
export async function callControl<T>(run: (telnyx: Telnyx) => Promise<T>): Promise<T> {
  try {
    return await withTelnyxToken((key) => run(telnyxClient(key)));
  } catch (err) {
    throw toTelnyxError(err);
  }
}

/**
 * Place a call from your number with `POST /v2/calls`. Its events go to the
 * Call Control app's webhook (TELNYX_VOICE_WEBHOOK_URL, the
 * /api/telnyx/voice route).
 */
export async function dial(to: string, opts: { clientState: string; timeLimitSecs: number; webhookUrl?: string | null }) {
  const connectionId = process.env.TELNYX_CONNECTION_ID?.trim();
  if (!connectionId) {
    throw new TelnyxError(
      "TELNYX_CONNECTION_ID isn't set, so this project can't place calls. Connect your Telnyx number to this project in Vercel and redeploy.",
      500,
    );
  }
  const from = process.env.TELNYX_PHONE_NUMBER;
  if (!from) {
    throw new TelnyxError(
      "TELNYX_PHONE_NUMBER isn't set. Connect your Telnyx phone number to this project in Vercel and redeploy.",
      500,
    );
  }
  const res = await callControl((t) =>
    t.calls.dial({
      connection_id: connectionId,
      from,
      to,
      client_state: opts.clientState,
      // Stop ringing after 30 seconds, and end the call after the time limit.
      timeout_secs: 30,
      time_limit_secs: opts.timeLimitSecs,
      // Only when incoming calls don't come to this app: this call's events still do.
      ...(opts.webhookUrl ? { webhook_url: opts.webhookUrl } : {}),
    }),
  );
  if (!res.data?.call_control_id) throw new TelnyxError("Telnyx 200: the response had no call data", 502);
  return res.data;
}

function toTelnyxError(err: unknown): unknown {
  if (err instanceof APIError && err.status) {
    // The SDK keeps the response body on err.error: { errors: [{ code, title, detail }] }.
    const body = err.error as { errors?: { code?: string; title?: string; detail?: string }[] } | undefined;
    const e = body?.errors?.[0];
    const what = e?.detail || e?.title || `HTTP ${err.status}`;
    return new TelnyxError(
      `Telnyx ${err.status}${e?.code ? ` (code ${e.code})` : ""}: ${what}`,
      err.status,
      e?.code,
      e?.title,
      e?.detail,
    );
  }
  return err;
}

/**
 * Verify `telnyx-signature-ed25519` over `${telnyx-timestamp}|${rawBody}` with
 * the SDK's `webhooks.unwrap`. Fails closed: no configured public key, no
 * headers, a stale timestamp (> 5 minutes) or a bad signature all return null.
 * On success, returns the parsed event. A correctly signed body that isn't JSON
 * throws a SyntaxError.
 */
export async function verifyTelnyxWebhook<T = unknown>(rawBody: string, headers: Headers): Promise<T | null> {
  if (!process.env.TELNYX_PUBLIC_KEY?.trim()) return null;
  try {
    const event = await telnyxClient().webhooks.unwrap(rawBody, { headers: Object.fromEntries(headers) });
    return event as T;
  } catch (err) {
    // unwrap checks the signature first and only then parses the body.
    if (err instanceof SyntaxError) throw err;
    return null;
  }
}

/**
 * Constant-time check of the password that protects the send form (and,
 * with CALL_FORM_PASSWORD as `expected`, the call form).
 * Fails closed when the password is not set, so a fresh deployment is
 * never an open relay that anyone can use to spend your prepaid balance.
 */
export function checkSendPassword(given: unknown, expected = process.env.SEND_FORM_PASSWORD): boolean {
  if (!expected || typeof given !== "string") return false;
  // Compare fixed-length scrypt keys (32 bytes), so not even the length leaks.
  // A low cost is enough here: nothing is stored, and attempts are rate-limited.
  const key = (s: string) => crypto.scryptSync(s, "telnyx-send-form", 32, { N: 1024 });
  return crypto.timingSafeEqual(key(given), key(expected));
}
