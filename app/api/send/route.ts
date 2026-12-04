import { last4 } from "@/lib/format";
import { ipAddress } from "@vercel/functions";
import {
  dailySends,
  DAY_TTL_S,
  dayKey,
  MAX_TEXT,
  PASSWORD_ATTEMPTS,
  PER_NUMBER_SENDS,
  WINDOW_TTL_S,
  windowKey,
} from "@/lib/limits";
import { readSid } from "@/lib/session";
import { classify } from "@/lib/status";
import { bump, count, getSession, isOptedOut, numberHash, pushFeed, setOptOut, setStatus } from "@/lib/store";
import { checkSendPassword, sendSms, TelnyxError, US_E164 } from "@/lib/telnyx";

/**
 * POST { text } -> texts the phone that paired with this browser.
 *
 * The recipient comes from the server-side session (the phone that texted
 * this browser's pairing code), never from the request, so a stranger who
 * opens the page can only ever text their own phone. Rate limits keep the
 * cost to a few cents a day. Replace this with your own auth when you build
 * on the template.
 *
 * POST { to, text, password } -> texts any US number. Only when
 * SEND_FORM_PASSWORD is set on the project; otherwise it's refused. It
 * counts toward the same daily cap, and each IP address gets a few
 * password attempts per 10 minutes.
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { to?: unknown; text?: unknown; password?: unknown } | null;
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (body && "password" in body) return passwordMode(req, body, text);

  const sid = readSid(req);
  const session = sid ? await getSession(sid) : null;
  if (!session) {
    return refuse(401, "Text your number first. Then you can text that phone from here.");
  }
  const to = session.number;
  if (!US_E164.test(to)) return refuse(400, `This page can only text US numbers. Your phone is ${session.last4}.`);
  if (!text) return refuse(400, "Enter a message.");
  if (text.length > MAX_TEXT) return refuse(400, `Keep it to ${MAX_TEXT} characters.`);
  if (await isOptedOut(to)) return refuse(403, "This phone opted out. Text START to your number to opt back in.");

  const perNumber = windowKey(`n:${to}`);
  const day = dayKey();
  const [inWindow, today] = await Promise.all([count(perNumber), count(day)]);
  if (inWindow >= PER_NUMBER_SENDS) {
    return refuse(429, `That's ${PER_NUMBER_SENDS} texts in 10 minutes. Try again in a few minutes.`);
  }
  if (today >= dailySends()) return refuse(429, DAILY_CAP);

  return deliver(to, text, async () => {
    await Promise.all([bump(perNumber, WINDOW_TTL_S), bump(day, DAY_TTL_S)]);
  });
}

async function passwordMode(req: Request, body: { to?: unknown; password?: unknown }, text: string) {
  if (!process.env.SEND_FORM_PASSWORD) {
    return refuse(403, "Sending to any number is off. Set SEND_FORM_PASSWORD in your Vercel project settings and redeploy.");
  }
  const attempts = windowKey(`pw:${ipAddress(req) ?? "unknown"}`);
  if ((await count(attempts)) >= PASSWORD_ATTEMPTS) {
    return refuse(429, "Too many password attempts. Try again in 10 minutes.");
  }
  if (!checkSendPassword(body.password)) {
    await bump(attempts, WINDOW_TTL_S);
    return refuse(401, "The password is incorrect.");
  }
  const to = typeof body.to === "string" ? body.to.replace(/[\s()-]/g, "") : "";
  if (!to || !text) return refuse(400, "Enter a phone number and a message.");
  if (!US_E164.test(to)) {
    return refuse(400, "Enter a US phone number in E.164 format, for example +14155550123. This integration only sends to US numbers.");
  }
  if (text.length > MAX_TEXT) return refuse(400, `Keep it to ${MAX_TEXT} characters.`);
  const day = dayKey();
  if ((await count(day)) >= dailySends()) return refuse(429, DAILY_CAP);
  return deliver(to, text, async () => {
    await bump(day, DAY_TTL_S);
  });
}

async function deliver(to: string, text: string, onSent?: () => Promise<void>) {
  try {
    const msg = await sendSms(to, text);
    const status = msg.to?.[0]?.status;
    if (msg.id) {
      // Awaited, so the page's next poll already shows the text.
      await Promise.all([
        setStatus(msg.id, classify({ status })),
        pushFeed([{ id: msg.id, dir: "out", last4: last4(to), nh: numberHash(to), text, at: Date.now() }]),
        onSent?.(),
      ]);
    }
    return Response.json({ id: msg.id, status });
  } catch (err) {
    if (err instanceof TelnyxError && classify({ syncError: err }).key === "optedout") {
      await setOptOut(to, true);
      return refuse(403, "This phone opted out. Text START to your number to opt back in.");
    }
    return refuse(errorStatus(err), err instanceof Error ? err.message : String(err));
  }
}

/**
 * 401 and 403 pass through: Telnyx refused this project's credentials (see
 * the README's troubleshooting). Other refusals are about the text itself
 * (400); anything else is Telnyx or the network failing (502).
 */
function errorStatus(err: unknown): number {
  if (!(err instanceof TelnyxError) || err.status >= 500) return 502;
  return err.status === 401 || err.status === 403 ? err.status : 400;
}

const DAILY_CAP = "This demo has sent its texts for today. Try again tomorrow.";

const refuse = (status: number, error: string) => Response.json({ error }, { status });
