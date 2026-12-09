import { ipAddress } from "@vercel/functions";
import { PAIR_TTL_S, SESSIONS_PER_IP, WINDOW_TTL_S, windowKey } from "@/lib/limits";
import { formatUs, qrPayload, smsHref } from "@/lib/format";
import { qrSvg } from "@/lib/qr";
import { readSid, newSid, sidCookie } from "@/lib/session";
import { bump, count, getSession, newCallPairing, newPairing } from "@/lib/store";
import { US_E164 } from "@/lib/telnyx";
import { callRefusal, callsGoTo, voiceEnabled } from "@/lib/voice";

export const dynamic = "force-dynamic";

/**
 * POST -> this browser's pairing code, plus the Messages link and QR code
 * that pre-fill "PING <code>". When calling is set up (TELNYX_CONNECTION_ID),
 * also a 4-digit `callCode` that a caller keys in to link their phone.
 *
 * POST, not GET, so link previews and crawlers never create codes (each one
 * is a cache write). The page calls it from the browser once it's visible.
 * A browser that's already paired gets no new code: codes are single use, and
 * only the person looking at this page can see one. Each IP address can
 * start a limited number of new sessions per 10 minutes.
 */
export async function POST(req: Request) {
  const number = process.env.TELNYX_PHONE_NUMBER;
  if (!number) return Response.json({ error: "TELNYX_PHONE_NUMBER isn't set." }, { status: 503, headers: noStore });

  let sid = readSid(req);
  const headers = new Headers(noStore);
  if (!sid) {
    const perIp = windowKey(`sess:${ipAddress(req) ?? "unknown"}`);
    if ((await count(perIp)) >= SESSIONS_PER_IP) {
      return Response.json({ error: "Too many new sessions from your network. Try again in a few minutes." }, { status: 429, headers: noStore });
    }
    await bump(perIp, WINDOW_TTL_S);
    sid = newSid();
    headers.set("set-cookie", sidCookie(sid, req));
  }

  const session = await getSession(sid);
  const pairing = session ? null : await newPairing(sid);
  const code = pairing?.code ?? null;
  const voice = voiceEnabled();
  // Keyed-in codes reach this app only when it answers the calls.
  const callPairing = voice && callsGoTo() === "app" && !session ? await newCallPairing(sid) : null;
  const ua = req.headers.get("user-agent") ?? "";
  const svg = await qrSvg(qrPayload(number, code));

  return Response.json(
    {
      code,
      expiresAt: pairing?.expiresAt ?? null,
      ttl: PAIR_TTL_S,
      smsHref: smsHref(number, code, ua),
      qrSvg: svg,
      qrAlt: `QR code that opens Messages with ${code ? `PING ${code}` : "PING"} to ${formatUs(number)}`,
      // Only when calling is set up, so SMS-only deployments answer exactly as before.
      ...(voice ? { callCode: callPairing?.code ?? null } : {}),
      paired: session
        ? {
            last4: session.last4,
            canSend: US_E164.test(session.number),
            ...(voice ? { canCall: callRefusal(session.number) === null } : {}),
          }
        : null,
    },
    { headers },
  );
}

export function GET() {
  return new Response("Use POST.", { status: 405, headers: { allow: "POST" } });
}

const noStore = { "cache-control": "no-store" };
