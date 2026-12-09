import { ipAddress } from "@vercel/functions";
import { last4 } from "@/lib/format";
import {
  CALL_TIME_LIMIT_S,
  callDayKey,
  dailyCalls,
  DAY_TTL_S,
  PASSWORD_ATTEMPTS,
  PER_NUMBER_CALLS,
  WINDOW_TTL_S,
  windowKey,
} from "@/lib/limits";
import { readSid } from "@/lib/session";
import { bump, count, getSession, numberHash, updateCall } from "@/lib/store";
import { checkSendPassword, dial, TelnyxError } from "@/lib/telnyx";
import { callbackWebhookUrl, callRefusal, encodeState, voiceEnabled } from "@/lib/voice";

/**
 * POST {} -> "Call me back": calls the phone that paired with this browser
 * (the phone that texted or called this page's code). When it's answered,
 * /api/telnyx/voice runs the same AI conversation as a call to your number.
 *
 * The number comes from the server-side session, never from the request, so
 * a stranger who opens the page can only ever call their own phone.
 *
 * It works whoever answers incoming calls (TELNYX_CALLS_GO_TO): when that
 * isn't your app, the call names this app's voice route as its webhook.
 *
 * POST { to, password } -> calls any US or Canadian number. Only when
 * CALL_FORM_PASSWORD is set on the project; otherwise it's refused. Each IP
 * address gets a few password attempts per 10 minutes.
 *
 * Both modes: never 911, 933 or other N11 codes; at most 3 calls per phone
 * per 10 minutes; at most DAILY_CALL_LIMIT (default 10) calls a day; each
 * call ends after 5 minutes. Replace this with your own auth when you build
 * on the template.
 */
export async function POST(req: Request) {
  if (!voiceEnabled()) {
    return refuse(
      503,
      "Calling isn't set up for this project: TELNYX_CONNECTION_ID isn't set. Connect your Telnyx number to this project in Vercel and redeploy.",
    );
  }
  const body = (await req.json().catch(() => null)) as { to?: unknown; password?: unknown } | null;

  let to: string;
  if (body && "password" in body) {
    const refused = await refuseWrongPassword(req, body.password);
    if (refused) return refused;
    to = typeof body.to === "string" ? body.to.replace(/[\s().-]/g, "") : "";
    if (!to) return refuse(400, "Enter a phone number.");
  } else {
    const sid = readSid(req);
    const session = sid ? await getSession(sid) : null;
    if (!session) return refuse(401, "Call or text your number with this page's code first. Then this page can call that phone.");
    to = session.number;
  }

  const why = callRefusal(to);
  if (why) return refuse(400, why);

  const perNumber = windowKey(`call:${to}`);
  const day = callDayKey();
  const [inWindow, today] = await Promise.all([count(perNumber), count(day)]);
  if (inWindow >= PER_NUMBER_CALLS) {
    return refuse(429, `That's ${PER_NUMBER_CALLS} calls to this phone in 10 minutes. Try again in a few minutes.`);
  }
  if (today >= dailyCalls()) return refuse(429, "This demo has placed its calls for today. Try again tomorrow.");

  try {
    const call = await dial(to, {
      clientState: encodeState({ dir: "out", step: "answering" }),
      timeLimitSecs: CALL_TIME_LIMIT_S,
      webhookUrl: callbackWebhookUrl(req.url),
    });
    // Awaited, so the page's next poll already shows the call.
    await Promise.all([
      bump(perNumber, WINDOW_TTL_S),
      bump(day, DAY_TTL_S),
      updateCall(
        call.call_control_id,
        { status: "ringing" },
        { id: `call:${call.call_session_id ?? call.call_control_id}`, dir: "out", last4: last4(to), nh: numberHash(to), text: "", at: Date.now() },
      ),
    ]);
    return Response.json({ id: `call:${call.call_session_id ?? call.call_control_id}`, to: last4(to) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (err instanceof TelnyxError && (err.status === 401 || err.status === 403)) {
      return refuse(
        err.status,
        `${msg} Telnyx refused the call: calling may not be enabled for this number's token yet. See the README's troubleshooting.`,
      );
    }
    // Other refusals are about the number (400); anything else is Telnyx or the network failing (502).
    return refuse(err instanceof TelnyxError && err.status < 500 ? 400 : 502, msg);
  }
}

/** Password mode's gate: a refusal, or null when the password is right. */
async function refuseWrongPassword(req: Request, given: unknown): Promise<Response | null> {
  if (!process.env.CALL_FORM_PASSWORD) {
    return refuse(403, "Calling any number is off. Set CALL_FORM_PASSWORD in your Vercel project settings and redeploy.");
  }
  const attempts = windowKey(`cpw:${ipAddress(req) ?? "unknown"}`);
  if ((await count(attempts)) >= PASSWORD_ATTEMPTS) {
    return refuse(429, "Too many password attempts. Try again in 10 minutes.");
  }
  if (!checkSendPassword(given, process.env.CALL_FORM_PASSWORD)) {
    await bump(attempts, WINDOW_TTL_S);
    return refuse(401, "The password is incorrect.");
  }
  return null;
}

const refuse = (status: number, error: string) => Response.json({ error }, { status });
