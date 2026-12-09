import { after } from "next/server";
import { last4 } from "@/lib/format";
import { CALL_CODE_ATTEMPTS, PER_NUMBER_CALLS, WINDOW_TTL_S, windowKey } from "@/lib/limits";
import {
  addDigit,
  bump,
  claimCallPairing,
  count,
  firstSeen,
  getCall,
  numberHash,
  setSession,
  updateCall,
  type CallInfo,
} from "@/lib/store";
import { callControl, TelnyxError, verifyTelnyxWebhook } from "@/lib/telnyx";
import {
  CALL_CODE,
  codesFromTranscript,
  type CallState,
  decodeState,
  encodeState,
  GATHER_INSTRUCTIONS,
  GATHER_PARAMETERS,
  GREETING,
  readResult,
  summary,
  VOICE,
  voiceEnabled,
} from "@/lib/voice";

/**
 * Call events from Telnyx (Call Control): one signed POST per event.
 *
 * The integration points your number's Call Control app here when you
 * connect the number to this project (TELNYX_VOICE_WEBHOOK_URL holds the URL).
 * That's when calls go to your app. When they go to your AI assistant, your
 * phone or nobody (TELNYX_CALLS_GO_TO), only "Call me back" calls come here.
 * So the route answers every incoming call it gets, without checking
 * TELNYX_CALLS_GO_TO: that variable only changes on the next deploy, and a
 * call routed here means calls go to your app now.
 *
 * The call flow, for a call to your number and for "Call me back":
 *  1. call.initiated (incoming): answer. A phone that called more than 3
 *     times in 10 minutes is turned away as busy instead (no charge).
 *  2. call.answered: start `gather_using_ai`. Telnyx's own AI greets the
 *     caller, asks what they need and collects the fields in
 *     GATHER_PARAMETERS. Telnyx runs the conversation; this route only
 *     handles the events.
 *  3. call.ai_gather.ended: speak a short summary.
 *  4. call.speak.ended: hang up.
 * Each step updates the call card on the page. A caller who keys in (or says)
 * the page's 4-digit code links their phone to that browser, which then sees
 * the transcript and result. Keyed digits arrive as separate webhooks about
 * half a second apart and can race (see addDigit in lib/store.ts), so a code
 * the AI hears as a whole user turn ("9063") pairs too. Nothing is recorded.
 *
 * Rules that matter:
 *  - Verify the signature first and fail closed (401). Never trust the body.
 *  - Await every Telnyx command before returning: Vercel stops the function
 *    once the response is sent. Commands use the same short-lived token as
 *    texts (no API key).
 *  - Each event is a separate invocation. Where the call is in the flow
 *    travels with the call in client_state; Telnyx sends it back each time.
 *  - Retries can deliver an event twice: dedupe on data.id, and pass it as
 *    command_id so Telnyx ignores a repeated command too.
 */
export const maxDuration = 30;

const seen = new Map<string, number>();
function alreadySeen(id: string): boolean {
  const now = Date.now();
  for (const [k, t] of seen) if (now - t > 10 * 60_000) seen.delete(k);
  if (seen.has(id)) return true;
  seen.set(id, now);
  return false;
}

type Payload = {
  call_control_id?: string;
  call_session_id?: string;
  direction?: "incoming" | "outgoing";
  client_state?: string;
  from?: string;
  to?: string;
  digit?: string;
  hangup_cause?: string;
  result?: unknown;
  status?: string;
  message_history?: { role?: string; content?: string }[];
};
type CallEvent = { data?: { id?: string; event_type?: string; occurred_at?: string; payload?: Payload } };

/** The transcript the page shows: the last few turns, trimmed. */
const MAX_TURNS = 12;
const MAX_TURN_CHARS = 200;

export async function POST(req: Request) {
  if (!process.env.TELNYX_PUBLIC_KEY) {
    console.error("TELNYX_PUBLIC_KEY isn't set, so every webhook is refused. Connect the phone number to this project and redeploy.");
  }
  const raw = await req.text();
  let event: CallEvent | null;
  try {
    event = await verifyTelnyxWebhook<CallEvent>(raw, req.headers);
  } catch {
    return new Response("bad json", { status: 400 });
  }
  if (!event) return new Response("invalid signature", { status: 401 });

  if (!voiceEnabled()) {
    // SMS-only deployment: no Call Control app is connected to this project.
    console.log("call event ignored: TELNYX_CONNECTION_ID isn't set. Redeploy after Vercel adds it.");
    return Response.json({ ok: true, ignored: true });
  }

  const id = event.data?.id;
  const eventType = event.data?.event_type;
  const p = event.data?.payload ?? {};
  const callId = p.call_control_id;
  if (!id || !eventType || !callId) return Response.json({ ok: true, ignored: true });
  if (alreadySeen(id) || !(await firstSeen(id))) return Response.json({ ok: true, duplicate: true });

  const state = decodeState(p.client_state);
  const dir: CallState["dir"] = state?.dir ?? (p.direction === "outgoing" ? "out" : "in");
  // The other party: the caller on a call to your number, the person called on "Call me back".
  const phone = dir === "in" ? p.from : p.to;
  // Log the last 4 digits only: function logs are often shared.
  console.log("call event", eventType, dir, state?.step ?? "-", last4(phone));

  try {
    const at = Date.parse(event.data?.occurred_at ?? "") || Date.now();
    await handle(eventType, id, at, callId, dir, state, phone, p);
  } catch (e) {
    // The caller may have hung up already; Telnyx then refuses the command.
    // Log it and still answer 200, so Telnyx doesn't retry the event.
    const msg = e instanceof Error ? e.message : String(e);
    if (e instanceof TelnyxError && (e.status === 401 || e.status === 403)) {
      console.error(`call command refused (${e.status}). Calls may not be enabled for this number's token yet; see the README's troubleshooting.`, msg);
    } else {
      console.error("call command failed", eventType, msg);
    }
  }
  return Response.json({ ok: true });
}

async function handle(
  eventType: string,
  eventId: string,
  at: number,
  callId: string,
  dir: CallState["dir"],
  state: CallState | null,
  phone: string | undefined,
  p: Payload,
) {
  const card = (patch: Partial<CallInfo>) => after(() => updateCall(callId, patch));

  switch (eventType) {
    case "call.initiated": {
      // "Call me back" calls also send call.initiated: /api/call already made their card.
      if (p.direction !== "incoming" || !phone) return;
      // Answer whatever TELNYX_CALLS_GO_TO says: Telnyx sends incoming calls here only when calls
      // go to your app, and this deployment's copy of the variable is stale until you redeploy.
      const recent = windowKey(`call-in:${phone}`);
      if ((await count(recent)) >= PER_NUMBER_CALLS) {
        // Busy, before answering: the caller isn't charged and neither are you.
        console.log("call turned away: too many calls from this phone", last4(phone));
        await callControl((t) => t.calls.actions.reject(callId, { cause: "USER_BUSY", command_id: eventId }));
        return;
      }
      await callControl((t) =>
        t.calls.actions.answer(callId, {
          client_state: encodeState({ dir: "in", step: "answering" }),
          command_id: eventId,
        }),
      );
      after(async () => {
        await bump(recent, WINDOW_TTL_S);
        await updateCall(
          callId,
          { status: "ringing" },
          { id: `call:${p.call_session_id ?? callId}`, dir: "in", last4: last4(phone), nh: numberHash(phone), text: "", at: Date.now() },
        );
      });
      return;
    }

    case "call.answered":
      await callControl((t) =>
        t.calls.actions.gatherUsingAI(callId, {
          greeting: GREETING[dir],
          parameters: GATHER_PARAMETERS,
          // A keyed or spoken page code is acknowledged, never taken as an answer.
          assistant: { instructions: GATHER_INSTRUCTIONS },
          voice: VOICE,
          // Live transcript on the page: one small webhook per turn.
          send_message_history_updates: true,
          client_state: encodeState({ dir, step: "gathering" }),
          command_id: eventId,
        }),
      );
      card({ status: "listening" });
      return;

    case "call.dtmf.received":
      // The caller keys in the page's code: link this phone to that browser.
      if (p.digit && /^\d$/.test(p.digit) && phone) {
        for (const code of await addDigit(callId, { d: p.digit, at, id: eventId })) {
          if (await pair(callId, code, phone)) break;
        }
      }
      return;

    case "call.ai_gather.message_history_updated":
      if (phone) await pairFromTranscript(callId, p.message_history, phone);
      card({ transcript: transcript(p.message_history) });
      return;

    case "call.ai_gather.ended": {
      const result = readResult(p.result);
      await callControl((t) =>
        t.calls.actions.speak(callId, {
          payload: summary(result),
          voice: VOICE,
          client_state: encodeState({ dir, step: "summary" }),
          command_id: eventId,
        }),
      );
      if (phone && !(await pairFromTranscript(callId, p.message_history, phone)) && result.code) {
        await pair(callId, result.code, phone);
      }
      const { code: _code, ...shown } = result;
      card({ status: "summary", result: shown, transcript: transcript(p.message_history) });
      return;
    }

    case "call.speak.ended":
      if (state?.step === "summary") await callControl((t) => t.calls.actions.hangup(callId, { command_id: eventId }));
      return;

    case "call.hangup":
      after(async () => {
        const prev = await getCall(callId);
        await updateCall(callId, { status: prev?.call?.status === "ringing" ? "missed" : "ended" });
      });
      return;

    default:
      // call.speak.started, call.conversation.* and the rest: nothing to do.
      return;
  }
}

/**
 * Link the phone on this call to the browser showing `code`. Returns true once
 * this call has linked a browser. Each different wrong code counts once, up to
 * CALL_CODE_ATTEMPTS per call; the same code offered again (by a later digit,
 * or by the transcript) isn't tried or counted twice.
 */
async function pair(callId: string, code: string, phone: string): Promise<boolean> {
  if ((await count(`callpaired:${callId}`)) > 0) return true;
  if (!CALL_CODE.test(code)) return false;
  const tried = `calltried:${callId}:${code}`;
  if ((await count(tried)) > 0) return false;
  const tries = `calltries:${callId}`;
  if ((await count(tries)) >= CALL_CODE_ATTEMPTS) return false;
  await bump(tried, WINDOW_TTL_S);
  const sid = await claimCallPairing(code);
  if (!sid) {
    await bump(tries, WINDOW_TTL_S);
    return false;
  }
  await setSession(sid, phone, last4(phone));
  await bump(`callpaired:${callId}`, WINDOW_TTL_S);
  console.log("call linked a browser", last4(phone));
  return true;
}

/** Pair with a code the caller keyed or said, as the AI's transcript recorded it. */
async function pairFromTranscript(callId: string, history: Payload["message_history"], phone: string): Promise<boolean> {
  for (const code of codesFromTranscript(history)) {
    if (await pair(callId, code, phone)) return true;
  }
  return false;
}

function transcript(history: Payload["message_history"]): CallInfo["transcript"] {
  return (history ?? [])
    .filter((m) => (m.role === "assistant" || m.role === "user") && typeof m.content === "string" && m.content.trim())
    .slice(-MAX_TURNS)
    .map((m) => ({ role: m.role as "assistant" | "user", text: (m.content as string).trim().slice(0, MAX_TURN_CHARS) }));
}
