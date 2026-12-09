import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as voiceHook } from "@/app/api/telnyx/voice/route";
import { POST as inbound } from "@/app/api/telnyx/inbound/route";
import { POST as callRoute } from "@/app/api/call/route";
import { POST as sessionPost } from "@/app/api/session/route";
import { GET as feedGet, type FeedResponse } from "@/app/api/feed/route";
import * as store from "@/lib/store";
import { resetTelnyxTokenForTests } from "@/lib/telnyx";
import { callbackWebhookUrl, callRefusal, codesFromTranscript, decodeState, encodeState, isServiceCode, readResult, summary } from "@/lib/voice";
import { flushAfter, memoryCache } from "./helpers";
import { cookieFrom, queued, received, signedHeaders, stubTelnyxEnv, telnyxReply } from "./fixtures";

vi.mock("next/server", () => import("./helpers"));

// The deployment's Vercel OIDC token, faked.
const oidcMock = vi.hoisted(() => vi.fn());
vi.mock("@vercel/oidc", () => ({ getVercelOidcToken: oidcMock }));

const fetchMock = vi.fn();
let mem: ReturnType<typeof memoryCache>;

beforeEach(() => {
  mem = memoryCache();
  store.setCacheForTests(mem.cache);
  store.resetDigitsForTests();
  vi.stubGlobal("fetch", fetchMock);
  stubTelnyxEnv();
  vi.stubEnv("TELNYX_CONNECTION_ID", "cc-app-1");
  vi.stubEnv("CALL_FORM_PASSWORD", "");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const CALLER = "+14155550123";
const OUR_NUMBER = "+13125550100";
const ok = () => telnyxReply(200, { data: { result: "ok" } });

let n = 0;
function callEvent(
  eventType: string,
  payload: Record<string, unknown> = {},
  opts: { id?: string; callId?: string; dir?: "in" | "out"; step?: "answering" | "gathering" | "summary"; at?: number } = {},
) {
  const dir = opts.dir ?? "in";
  return JSON.stringify({
    data: {
      id: opts.id ?? `evt-call-${++n}`,
      event_type: eventType,
      ...(opts.at ? { occurred_at: new Date(opts.at).toISOString() } : {}),
      payload: {
        call_control_id: opts.callId ?? "v3:call-1",
        call_session_id: "sess-1",
        direction: dir === "in" ? "incoming" : "outgoing",
        from: dir === "in" ? CALLER : OUR_NUMBER,
        to: dir === "in" ? OUR_NUMBER : CALLER,
        ...(opts.step ? { client_state: encodeState({ dir, step: opts.step }) } : {}),
        ...payload,
      },
    },
  });
}

const hook = async (body: string, headers: Record<string, string> = signedHeaders(body)) => {
  const res = await voiceHook(new Request("https://app.test/api/telnyx/voice", { method: "POST", body, headers }));
  await flushAfter();
  return res;
};
const newSession = async () => {
  const res = await sessionPost(new Request("https://app.test/api/session", { method: "POST" }));
  return { cookie: cookieFrom(res), json: (await res.json()) as { code: string; callCode?: string | null; paired: unknown } };
};
const feed = async (cookie?: string) =>
  (await (await feedGet(new Request("https://app.test/api/feed", { headers: cookie ? { cookie } : {} }))).json()) as Extract<
    FeedResponse,
    { ver: number | null }
  >;
const callAs = (cookie: string | null, body: unknown = {}, ip = "203.0.113.7") =>
  callRoute(
    new Request("https://app.test/api/call", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { ...(cookie ? { cookie } : {}), "x-real-ip": ip },
    }),
  );
const url = (i = 0) => String(fetchMock.mock.calls[i][0]);
const sentBody = (i = 0) => JSON.parse(fetchMock.mock.calls[i][1].body);
const dialed = (to = CALLER, callId = "v3:out-1") =>
  telnyxReply(200, {
    data: { call_control_id: callId, call_leg_id: "leg-1", call_session_id: `sess-${callId}`, is_alive: false, record_type: "call", to },
  });

/** Pair a browser with CALLER by texting its code. */
async function pairedBySms(from = CALLER) {
  const s = await newSession();
  fetchMock.mockResolvedValueOnce(telnyxReply(200, queued("pong-1", from)));
  const body = received(`PING ${s.json.code}`, { from });
  await inbound(new Request("https://app.test/api/telnyx/inbound", { method: "POST", body, headers: signedHeaders(body) }));
  await flushAfter();
  fetchMock.mockReset();
  return s.cookie;
}

describe("POST /api/telnyx/voice: signature and dedupe", () => {
  it("refuses an unsigned or tampered webhook", async () => {
    const body = callEvent("call.initiated");
    expect((await hook(body, { "content-type": "application/json" })).status).toBe(401);
    expect((await hook(body.replace("v3:call-1", "v3:call-2"), signedHeaders(body))).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("is inert without TELNYX_CONNECTION_ID: 200, no commands", async () => {
    vi.stubEnv("TELNYX_CONNECTION_ID", "");
    const res = await hook(callEvent("call.initiated"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, ignored: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("handles an event once, also on a fresh instance (cache-backed dedupe)", async () => {
    fetchMock.mockImplementation(async () => ok());
    const body = callEvent("call.initiated", {}, { id: "evt-dup" });
    await hook(body);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const again = await hook(body);
    expect(await again.json()).toEqual({ ok: true, duplicate: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // A new function instance: fresh modules (an empty Map), the same shared cache.
    vi.resetModules();
    (await import("@/lib/store")).setCacheForTests(mem.cache);
    const fresh = await import("@/app/api/telnyx/voice/route");
    const res = await fresh.POST(new Request("https://app.test/api/telnyx/voice", { method: "POST", body, headers: signedHeaders(body) }));
    expect(await res.json()).toEqual({ ok: true, duplicate: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("answers 200 when a command fails (the caller hung up), so Telnyx doesn't retry", async () => {
    fetchMock.mockResolvedValueOnce(telnyxReply(422, { errors: [{ code: "90018", title: "Call has already ended" }] }));
    const res = await hook(callEvent("call.answered", {}, { step: "answering" }));
    expect(res.status).toBe(200);
  });
});

describe("POST /api/telnyx/voice: the call flow", () => {
  it("call.initiated (incoming): answers before responding, with the key and client_state", async () => {
    let answered = false;
    fetchMock.mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, 10));
      answered = true;
      return ok();
    });
    const body = callEvent("call.initiated", {}, { id: "evt-init" });
    const res = await voiceHook(new Request("https://app.test/api/telnyx/voice", { method: "POST", body, headers: signedHeaders(body) }));
    expect(answered).toBe(true);
    expect(res.status).toBe(200);
    expect(url()).toBe("https://api.telnyx.com/v2/calls/v3:call-1/actions/answer");
    // The same token source as texts (here the test key; on Vercel, the OIDC token).
    expect(new Headers(fetchMock.mock.calls[0][1].headers).get("authorization")).toBe("Bearer KEY_TEST");
    expect(sentBody()).toMatchObject({ command_id: "evt-init" });
    expect(decodeState(sentBody().client_state)).toEqual({ dir: "in", step: "answering" });
    await flushAfter();
    const f = await feed();
    expect(f.items?.[0]).toMatchObject({ kind: "call", dir: "in", last4: "•••0123", mine: false, call: { status: "ringing" } });
  });

  it("call.initiated (outgoing) sends no command: /api/call already placed it", async () => {
    await hook(callEvent("call.initiated", {}, { dir: "out", step: "answering" }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("call.answered: starts gather_using_ai with the greeting and the fields to collect", async () => {
    fetchMock.mockResolvedValueOnce(ok());
    await hook(callEvent("call.answered", {}, { step: "answering" }));
    expect(url()).toMatch(/\/v2\/calls\/v3:call-1\/actions\/gather_using_ai$/);
    const b = sentBody();
    expect(b.greeting).toBe("Hi, this is your Vercel app. What can I help with?");
    // The page code isn't a field: a caller who keys it in first would "answer" with it and end the gather.
    expect(Object.keys(b.parameters.properties)).toEqual(["name", "reason"]);
    expect(b.parameters.required).toEqual(["name", "reason"]);
    // Instructions: a code is acknowledged and the conversation goes on.
    expect(b.assistant.instructions).toContain("Thanks, you're linked to the page.");
    expect(b.assistant.instructions).toMatch(/Never end the conversation because of a code/);
    expect(b.send_message_history_updates).toBe(true);
    expect(decodeState(b.client_state)).toEqual({ dir: "in", step: "gathering" });
  });

  it("call.answered on 'Call me back' uses the call-back greeting", async () => {
    fetchMock.mockResolvedValueOnce(ok());
    await hook(callEvent("call.answered", {}, { dir: "out", step: "answering" }));
    expect(sentBody().greeting).toBe("Hi, this is your Vercel app calling you back. What can I help with?");
  });

  it("call.ai_gather.ended: speaks a summary; speak.ended: hangs up; hangup: card ends", async () => {
    fetchMock.mockImplementation(async () => ok());
    await hook(callEvent("call.initiated"));
    await hook(
      callEvent(
        "call.ai_gather.ended",
        {
          status: "valid",
          result: { name: "Sam", reason: "check my order" },
          message_history: [
            { role: "assistant", content: "Hi, this is your Vercel app. What can I help with?" },
            { role: "user", content: "I'm Sam, checking my order." },
          ],
        },
        { step: "gathering" },
      ),
    );
    expect(url(1)).toMatch(/\/actions\/speak$/);
    expect(sentBody(1).payload).toBe("Thanks, Sam. I've noted: check my order. You'll see this on the web page now. Goodbye.");
    expect(decodeState(sentBody(1).client_state)).toEqual({ dir: "in", step: "summary" });

    await hook(callEvent("call.speak.ended", {}, { step: "summary" }));
    expect(url(2)).toMatch(/\/actions\/hangup$/);

    // A speak.ended that isn't the summary hangs nothing up.
    await hook(callEvent("call.speak.ended", {}, { step: "gathering" }));
    expect(fetchMock).toHaveBeenCalledTimes(3);

    await hook(callEvent("call.hangup", { hangup_cause: "normal_clearing" }));
    const f = await feed();
    // Strangers see that a call happened, never what was said.
    expect(f.items?.[0]).toEqual(expect.objectContaining({ kind: "call", call: { status: "ended" }, mine: false }));
    expect(JSON.stringify(f)).not.toContain("Sam");
  });

  it("a call hung up while ringing shows as not answered", async () => {
    fetchMock.mockImplementation(async () => ok());
    await hook(callEvent("call.initiated"));
    await hook(callEvent("call.hangup", { hangup_cause: "originator_cancel" }));
    expect((await feed()).items?.[0].call).toEqual({ status: "missed" });
  });

  it("turns away a phone that called 3 times in 10 minutes, as busy, before answering", async () => {
    fetchMock.mockImplementation(async () => ok());
    for (let i = 0; i < 3; i++) await hook(callEvent("call.initiated", {}, { callId: `v3:c${i}` }));
    await hook(callEvent("call.initiated", {}, { callId: "v3:c4" }));
    expect(url(3)).toMatch(/\/v2\/calls\/v3:c4\/actions\/reject$/);
    expect(sentBody(3)).toMatchObject({ cause: "USER_BUSY" });
  });
});

describe("pairing a browser by phone call", () => {
  it("the session offers a 4-digit call code only when calling is set up", async () => {
    const s = await newSession();
    expect(s.json.callCode).toMatch(/^\d{4}$/);
    vi.stubEnv("TELNYX_CONNECTION_ID", "");
    const plain = await newSession();
    expect("callCode" in plain.json).toBe(false);
  });

  it("keying in the code links the caller's phone; the browser then sees the transcript", async () => {
    fetchMock.mockImplementation(async () => ok());
    const s = await newSession();
    await hook(callEvent("call.initiated"));
    for (const digit of s.json.callCode as string) await hook(callEvent("call.dtmf.received", { digit }));
    await hook(
      callEvent("call.ai_gather.message_history_updated", {
        message_history: [{ role: "user", content: "Hello there" }],
      }),
    );
    const f = await feed(s.cookie);
    expect(f.paired).toEqual({ last4: "•••0123" });
    expect(f.items?.[0]).toMatchObject({ mine: true, call: { status: "ringing", transcript: [{ role: "user", text: "Hello there" }] } });
  });

  it("saying the code works too (\"my code is 1 1 5 4\" in the transcript)", async () => {
    fetchMock.mockImplementation(async () => ok());
    const s = await newSession();
    const code = s.json.callCode as string;
    await hook(callEvent("call.initiated"));
    await hook(
      callEvent(
        "call.ai_gather.ended",
        { result: { name: "Ana", reason: "demo" }, message_history: [{ role: "user", content: `My code is ${code.split("").join(" ")}.` }] },
        { step: "gathering" },
      ),
    );
    const f = await feed(s.cookie);
    expect(f.paired).toEqual({ last4: "•••0123" });
    expect(f.items?.[0].call?.result).toEqual({ name: "Ana", reason: "demo" });
  });

  it("the live bug: keying the code first still pairs, and the conversation carries on", async () => {
    fetchMock.mockImplementation(async () => ok());
    const s = await newSession();
    const code = s.json.callCode as string;
    await hook(callEvent("call.initiated"));
    // Keyed first: the AI records it as the caller's first turn, acknowledges it and asks again.
    await hook(
      callEvent("call.ai_gather.message_history_updated", {
        message_history: [
          { role: "assistant", content: "Hi, this is your Vercel app. What can I help with?" },
          { role: "user", content: code },
          { role: "assistant", content: "Thanks, you're linked to the page. How can I help?" },
        ],
      }),
    );
    expect((await feed(s.cookie)).paired).toEqual({ last4: "•••0123" });
    // The gather isn't over: no summary is spoken until call.ai_gather.ended.
    expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith("/actions/speak"))).toBe(false);
  });

  it("stops trying after 5 different wrong codes in one call", async () => {
    fetchMock.mockImplementation(async () => ok());
    const s = await newSession();
    const right = s.json.callCode as string;
    const wrong = ["1111", "2222", "3333", "4444", "5555", "6666"].filter((c) => c !== right).slice(0, 5);
    for (const code of wrong) await hook(said(code));
    await hook(said(right));
    expect((await feed(s.cookie)).paired).toBeNull();
  });

  it("the same wrong code offered again counts once", async () => {
    fetchMock.mockImplementation(async () => ok());
    const s = await newSession();
    const wrong = s.json.callCode === "0000" ? "1111" : "0000";
    for (let i = 0; i < 8; i++) await hook(said(wrong));
    await hook(said(s.json.callCode as string));
    expect((await feed(s.cookie)).paired).toEqual({ last4: "•••0123" });
  });
});

/** A transcript update whose newest user turn is `text`. */
const said = (text: string, extra: { role: string; content: string }[] = []) =>
  callEvent("call.ai_gather.message_history_updated", {
    message_history: [{ role: "assistant", content: "Hi, this is your Vercel app. What can I help with?" }, ...extra, { role: "user", content: text }],
  });

/**
 * The live race: each digit is its own webhook ~0.5 s apart, and a read from
 * the Vercel runtime cache can miss the previous write. This cache returns
 * the value from before the latest write for the digit buffer ("dtmf").
 */
function staleDigitCache() {
  const base = memoryCache();
  const prev = new Map<string, unknown>();
  const lastName = new Map<string, string | undefined>();
  const cache: typeof base.cache = {
    ...base.cache,
    async get(key) {
      if (lastName.get(key) === "dtmf") return structuredClone(prev.get(key) ?? null);
      return base.cache.get(key);
    },
    async set(key, value, o) {
      prev.set(key, await base.cache.get(key));
      lastName.set(key, o?.name);
      return base.cache.set(key, value, o);
    },
  };
  return cache;
}

describe("pairing races (keyed digits are separate webhooks)", () => {
  it("fast keying with stale cache reads still pairs on a warm instance", async () => {
    store.setCacheForTests(staleDigitCache());
    fetchMock.mockImplementation(async () => ok());
    const s = await newSession();
    const t0 = Date.now();
    const digits = (s.json.callCode as string).split("");
    for (const [i, digit] of digits.entries()) await hook(callEvent("call.dtmf.received", { digit }, { at: t0 + i * 500 }));
    expect((await feed(s.cookie)).paired).toEqual({ last4: "•••0123" });
  });

  it("digits that arrive out of order pair by occurred_at", async () => {
    fetchMock.mockImplementation(async () => ok());
    const s = await newSession();
    const t0 = Date.now();
    const digits = (s.json.callCode as string).split("").map((digit, i) => ({ digit, at: t0 + i * 500 }));
    for (const i of [0, 1, 3, 2]) await hook(callEvent("call.dtmf.received", { digit: digits[i].digit }, { at: digits[i].at }));
    expect((await feed(s.cookie)).paired).toEqual({ last4: "•••0123" });
  });

  it("digits split across cold instances get lost, and the transcript pairs instead (the live bug)", async () => {
    const cache = staleDigitCache();
    store.setCacheForTests(cache);
    fetchMock.mockImplementation(async () => ok());
    const s = await newSession();
    const code = s.json.callCode as string;
    const t0 = Date.now();
    // Each digit on a fresh function instance: empty in-memory buffer, stale cache.
    for (const [i, digit] of code.split("").entries()) {
      vi.resetModules();
      (await import("@/lib/store")).setCacheForTests(cache);
      const fresh = (await import("@/app/api/telnyx/voice/route")).POST;
      const body = callEvent("call.dtmf.received", { digit }, { at: t0 + i * 500 });
      await fresh(new Request("https://app.test/api/telnyx/voice", { method: "POST", body, headers: signedHeaders(body) }));
    }
    expect((await feed(s.cookie)).paired).toBeNull();
    // Telnyx's AI heard the keyed digits as one user turn.
    await hook(said(code));
    expect((await feed(s.cookie)).paired).toEqual({ last4: "•••0123" });
  });

  it("codesFromTranscript: digits alone or after 'code' / 'my code is', nothing inside other words", () => {
    const user = (content: string) => [{ role: "user", content }];
    for (const t of ["1154", "1 1 5 4", "11-54.", "Code 1154", "my code is 1 1 5 4.", "The code is, 1154", "page code: 1154"]) {
      expect(codesFromTranscript(user(t)), t).toEqual(["1154"]);
    }
    for (const t of ["my zip is 1154", "1154 Main Street", "call 11540", "my code is 115", "code 1154 and my name is Sam"]) {
      expect(codesFromTranscript(user(t)), t).toEqual([]);
    }
  });

  it("transcript codes allow spaces, dashes and a full stop, and only whole user turns count", async () => {
    fetchMock.mockImplementation(async () => ok());
    const s = await newSession();
    const code = s.json.callCode as string;
    // An assistant turn, or a user turn with other words, doesn't pair.
    await hook(
      callEvent("call.ai_gather.message_history_updated", {
        message_history: [
          { role: "assistant", content: code },
          { role: "user", content: `my code is ${code} and my name is Sam` },
        ],
      }),
    );
    expect((await feed(s.cookie)).paired).toBeNull();
    await hook(said(`${code.slice(0, 2)}-${code.slice(2)}.`));
    expect((await feed(s.cookie)).paired).toEqual({ last4: "•••0123" });
  });

  it("call.ai_gather.ended pairs from the transcript too", async () => {
    fetchMock.mockImplementation(async () => ok());
    const s = await newSession();
    const code = s.json.callCode as string;
    await hook(
      callEvent(
        "call.ai_gather.ended",
        { result: { name: "Ana", reason: "read a code" }, message_history: [{ role: "user", content: code.split("").join(" ") }] },
        { step: "gathering" },
      ),
    );
    expect((await feed(s.cookie)).paired).toEqual({ last4: "•••0123" });
  });
});

describe("POST /api/call", () => {
  it("explains itself without TELNYX_CONNECTION_ID", async () => {
    vi.stubEnv("TELNYX_CONNECTION_ID", "");
    const res = await callAs(null);
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toContain("TELNYX_CONNECTION_ID");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a browser that hasn't paired, and ignores a `to` without a password", async () => {
    const res = await callAs(null, { to: "+16465550199" });
    expect(res.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("calls only the paired phone, with the connection id, client_state and a time limit", async () => {
    const cookie = await pairedBySms();
    fetchMock.mockResolvedValueOnce(dialed());
    const res = await callAs(cookie, { to: "+16465550199" });
    expect(res.status).toBe(200);
    expect(url()).toBe("https://api.telnyx.com/v2/calls");
    expect(sentBody()).toMatchObject({ connection_id: "cc-app-1", from: OUR_NUMBER, to: CALLER, time_limit_secs: 300, timeout_secs: 30 });
    expect(decodeState(sentBody().client_state)).toEqual({ dir: "out", step: "answering" });
    const f = await feed(cookie);
    expect(f.items?.[0]).toMatchObject({ kind: "call", dir: "out", mine: true, call: { status: "ringing" } });
    // No delivery-status lookups for a call.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("pairs by phone call too: a phone that keyed in the code can be called back", async () => {
    fetchMock.mockImplementation(async () => ok());
    const s = await newSession();
    for (const digit of s.json.callCode as string) await hook(callEvent("call.dtmf.received", { digit }));
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(dialed());
    expect((await callAs(s.cookie)).status).toBe(200);
    expect(sentBody()).toMatchObject({ to: CALLER });
  });

  it("allows 3 calls per phone per 10 minutes", async () => {
    const cookie = await pairedBySms();
    fetchMock.mockImplementation(async () => dialed(CALLER, `v3:${Math.random()}`));
    for (let i = 0; i < 3; i++) expect((await callAs(cookie)).status).toBe(200);
    expect((await callAs(cookie)).status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("stops at DAILY_CALL_LIMIT (default 10), counted separately from texts", async () => {
    vi.stubEnv("DAILY_CALL_LIMIT", "1");
    vi.stubEnv("DAILY_SEND_LIMIT", "1");
    // The PONG used up today's one text; calls have their own cap.
    const cookie = await pairedBySms();
    fetchMock.mockImplementation(async () => dialed(CALLER, `v3:${Math.random()}`));
    expect((await callAs(cookie)).status).toBe(200);
    const res = await callAs(cookie);
    expect(res.status).toBe(429);
    expect(((await res.json()) as { error: string }).error).toContain("calls for today");
  });

  it("uses the direct Vercel OIDC token, like texts: no API key", async () => {
    const cookie = await pairedBySms();
    resetTelnyxTokenForTests();
    vi.stubEnv("TELNYX_API_KEY", "");
    vi.stubEnv("TELNYX_SERVICE_ACCOUNT_ID", "sa-1");
    oidcMock.mockResolvedValue("vercel-oidc-jwt");
    fetchMock.mockResolvedValueOnce(dialed());
    expect((await callAs(cookie)).status).toBe(200);
    expect(oidcMock).toHaveBeenCalledWith({ audience: "https://api.telnyx.com/v2/iam/service_accounts/sa-1" });
    expect(new Headers(fetchMock.mock.calls[0][1].headers).get("authorization")).toBe("Bearer vercel-oidc-jwt");
  });

  it("passes a 403 through with a hint: calling isn't enabled for the token yet", async () => {
    const cookie = await pairedBySms();
    fetchMock.mockResolvedValueOnce(telnyxReply(403, { errors: [{ code: "10010", title: "Forbidden" }] }));
    const res = await callAs(cookie);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toContain("troubleshooting");
  });

  describe("password mode", () => {
    it("is off without CALL_FORM_PASSWORD, even with SEND_FORM_PASSWORD set", async () => {
      vi.stubEnv("SEND_FORM_PASSWORD", "hunter2");
      const res = await callAs(null, { to: "+16465550199", password: "hunter2" });
      expect(res.status).toBe(403);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("calls any US or Canadian number with the right password", async () => {
      vi.stubEnv("CALL_FORM_PASSWORD", "dial-me");
      fetchMock.mockResolvedValueOnce(dialed("+14165550123"));
      const res = await callAs(null, { to: "+1 (416) 555-0123", password: "dial-me" });
      expect(res.status).toBe(200);
      expect(sentBody()).toMatchObject({ to: "+14165550123" });
    });

    it("never dials 911, 933, N11 codes or +1 Caribbean numbers", async () => {
      vi.stubEnv("CALL_FORM_PASSWORD", "dial-me");
      for (const to of ["911", "+1911", "933", "411", "+14159115555", "+19115550123", "+18765550123", "+447700900123"]) {
        const res = await callAs(null, { to, password: "dial-me" }, `198.51.100.${++n % 250}`);
        expect(res.status, to).toBe(400);
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("allows 10 wrong passwords per IP address per 10 minutes", async () => {
      vi.stubEnv("CALL_FORM_PASSWORD", "dial-me");
      for (let i = 0; i < 10; i++) expect((await callAs(null, { to: "+16465550199", password: `g${i}` })).status).toBe(401);
      expect((await callAs(null, { to: "+16465550199", password: "dial-me" })).status).toBe(429);
      expect(fetchMock).not.toHaveBeenCalled();
      fetchMock.mockResolvedValueOnce(dialed("+16465550199"));
      expect((await callAs(null, { to: "+16465550199", password: "dial-me" }, "198.51.100.1")).status).toBe(200);
    });

    it("counts toward the daily cap", async () => {
      vi.stubEnv("CALL_FORM_PASSWORD", "dial-me");
      vi.stubEnv("DAILY_CALL_LIMIT", "1");
      fetchMock.mockImplementation(async () => dialed("+16465550199", `v3:${Math.random()}`));
      expect((await callAs(null, { to: "+16465550199", password: "dial-me" })).status).toBe(200);
      expect((await callAs(null, { to: "+16465550198", password: "dial-me" })).status).toBe(429);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });
});

describe("calls go to the app, an AI assistant, your phone or nobody (TELNYX_CALLS_GO_TO)", () => {
  it("app mode (or unset): 'Call me back' leaves the webhook to the Call Control app, as before", async () => {
    for (const mode of ["", "app"]) {
      vi.stubEnv("TELNYX_CALLS_GO_TO", mode);
      const cookie = await pairedBySms();
      fetchMock.mockResolvedValueOnce(dialed());
      expect((await callAs(cookie)).status).toBe(200);
      expect(sentBody()).not.toHaveProperty("webhook_url");
      fetchMock.mockReset();
      mem = memoryCache();
      store.setCacheForTests(mem.cache);
    }
  });

  it.each(["assistant", "forward", "nobody"])("%s mode: 'Call me back' still works, and its events come to this app", async (mode) => {
    vi.stubEnv("TELNYX_CALLS_GO_TO", mode);
    vi.stubEnv("TELNYX_VOICE_WEBHOOK_URL", "");
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "my-app.vercel.app");
    const cookie = await pairedBySms();
    fetchMock.mockResolvedValueOnce(dialed());
    expect((await callAs(cookie)).status).toBe(200);
    expect(sentBody()).toMatchObject({ connection_id: "cc-app-1", to: CALLER, webhook_url: "https://my-app.vercel.app/api/telnyx/voice" });
  });

  it("the callback webhook prefers TELNYX_VOICE_WEBHOOK_URL, then the production domain, then the request's own domain", () => {
    const env = (e: Record<string, string>) => ({ TELNYX_CONNECTION_ID: "cc", TELNYX_CALLS_GO_TO: "assistant", ...e });
    expect(callbackWebhookUrl("https://x.test/api/call", env({ TELNYX_VOICE_WEBHOOK_URL: "https://set.test/api/telnyx/voice" }))).toBe(
      "https://set.test/api/telnyx/voice",
    );
    expect(callbackWebhookUrl("https://x.test/api/call", env({ VERCEL_PROJECT_PRODUCTION_URL: "prod.test" }))).toBe(
      "https://prod.test/api/telnyx/voice",
    );
    expect(callbackWebhookUrl("https://x.test/api/call", env({}))).toBe("https://x.test/api/telnyx/voice");
    expect(callbackWebhookUrl("https://x.test/api/call", { TELNYX_CONNECTION_ID: "cc" })).toBeNull();
  });

  it.each(["assistant", "forward", "nobody"])(
    "stale %s env (switched to 'Your Vercel app', not redeployed yet): an incoming call is answered and the AI gather starts",
    async (mode) => {
      vi.stubEnv("TELNYX_CALLS_GO_TO", mode);
      fetchMock.mockImplementation(async () => ok());
      await hook(callEvent("call.initiated", {}, { id: `evt-init-${mode}` }));
      expect(url(0)).toBe("https://api.telnyx.com/v2/calls/v3:call-1/actions/answer");
      expect(sentBody(0)).toMatchObject({ command_id: `evt-init-${mode}` });
      expect(decodeState(sentBody(0).client_state)).toEqual({ dir: "in", step: "answering" });
      await hook(callEvent("call.answered", {}, { id: `evt-ans-${mode}`, step: "answering" }));
      expect(url(1)).toBe("https://api.telnyx.com/v2/calls/v3:call-1/actions/gather_using_ai");
      expect(sentBody(1).greeting).toBe("Hi, this is your Vercel app. What can I help with?");
      expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith("/actions/reject"))).toBe(false);
      expect((await feed()).items?.[0]).toMatchObject({ kind: "call", dir: "in", call: { status: "listening" } });
    },
  );

  it("in other modes, 'Call me back' calls still run the AI flow in this app", async () => {
    vi.stubEnv("TELNYX_CALLS_GO_TO", "assistant");
    fetchMock.mockResolvedValueOnce(ok());
    await hook(callEvent("call.answered", {}, { dir: "out", step: "answering" }));
    expect(url()).toBe("https://api.telnyx.com/v2/calls/v3:call-1/actions/gather_using_ai");
  });

  it("the session offers a call code only when the app answers calls", async () => {
    expect((await newSession()).json.callCode).toMatch(/^\d{4}$/);
    vi.stubEnv("TELNYX_CALLS_GO_TO", "assistant");
    const s = await newSession();
    expect(s.json.callCode).toBeNull();
    expect(s.json.code).toBeTruthy();
  });
});

describe("lib/voice", () => {
  it("isServiceCode: 911, 933 and every N11, in any form", () => {
    for (const s of ["911", "+1911", "1-911", "933", "211", "311", "411", "511", "611", "711", "811", "+1 (911) 555-0123", "+14155115555"]) {
      expect(isServiceCode(s), s).toBe(true);
    }
    for (const s of ["+14155550123", "112", "+16465550199", "999"]) expect(isServiceCode(s), s).toBe(false);
  });

  it("callRefusal: US and Canada only", () => {
    expect(callRefusal("+14155550123")).toBeNull();
    expect(callRefusal("+16045550123")).toBeNull();
    expect(callRefusal("+18095550123")).toMatch(/US or Canadian/);
    expect(callRefusal("+442071838750")).toMatch(/US or Canadian/);
    expect(callRefusal("911")).toMatch(/never calls 911/);
  });

  it("readResult keeps short strings and only a 4-digit code; summary reads naturally", () => {
    expect(readResult({ name: " Sam ", reason: "x".repeat(500), code: "1 2 3 4" })).toEqual({
      name: "Sam",
      reason: "x".repeat(160),
      code: "1234",
    });
    expect(readResult({ code: "12" })).toEqual({ name: undefined, reason: undefined });
    expect(readResult(null)).toEqual({ name: undefined, reason: undefined });
    expect(summary({})).toBe("Thanks. You'll see this on the web page now. Goodbye.");
  });

  it("client_state round-trips and ignores anything else", () => {
    expect(decodeState(encodeState({ dir: "out", step: "summary" }))).toEqual({ dir: "out", step: "summary" });
    expect(decodeState("not base64 json")).toBeNull();
    expect(decodeState(undefined)).toBeNull();
  });
});
