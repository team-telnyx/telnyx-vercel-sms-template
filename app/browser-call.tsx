"use client";
import { useEffect, useRef, useState } from "react";
// Types only: the SDK itself loads on the first click, so pages without this button never download it.
import type { Call, INotification, TelnyxRTC } from "@telnyx/webrtc";
import { BROWSER_CALL_LIMIT_MS } from "@/lib/voice";

type Phase =
  | { kind: "idle" }
  | { kind: "mic" }
  | { kind: "connecting"; retrying?: boolean }
  | { kind: "connected"; since: number }
  | { kind: "ended"; why: string }
  | { kind: "failed"; why: string };

/** Telnyx sometimes refuses a new anonymous login for a minute after a call: wait, then try once more. */
const RETRY_AFTER_MS = 30_000;
/** Give up on a login or call that hasn't connected after this long. */
const CONNECT_TIMEOUT_MS = 20_000;

const TRY_AGAIN = "Couldn't reach your assistant. Try again in a minute.";

/**
 * "Talk to it in your browser": a WebRTC call to your Telnyx AI assistant,
 * with anonymous login (no key, no token). It can only reach that assistant:
 * no phone numbers, no 911. Shown only when TELNYX_ASSISTANT_WEB_CALLS is on,
 * because anyone with the page open can start a call billed to your account.
 */
export function BrowserCall({ assistantId }: { assistantId: string }) {
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [muted, setMuted] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const audio = useRef<HTMLAudioElement>(null);
  const client = useRef<TelnyxRTC | null>(null);
  const call = useRef<Call | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const attempt = useRef(0);

  function clearTimers() {
    for (const t of timers.current) clearTimeout(t);
    timers.current = [];
  }

  function teardown() {
    clearTimers();
    const c = client.current;
    client.current = null;
    call.current = null;
    if (c) void c.disconnect().catch(() => {});
  }

  useEffect(() => teardown, []);

  useEffect(() => {
    if (phase.kind !== "connected") return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [phase.kind]);

  /** Login failed or timed out: retry once after 30 s, then ask the visitor to try again later. */
  function loginFailed(myAttempt: number, retried: boolean) {
    if (myAttempt !== attempt.current) return;
    teardown();
    if (retried) {
      setPhase({ kind: "failed", why: TRY_AGAIN });
      return;
    }
    setPhase({ kind: "connecting", retrying: true });
    timers.current.push(setTimeout(() => void connect(true), RETRY_AFTER_MS));
  }

  async function start() {
    setPhase({ kind: "mic" });
    try {
      // Ask for the microphone first, so a refusal gets a clear message.
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      for (const track of stream.getTracks()) track.stop();
    } catch {
      setPhase({ kind: "failed", why: "Allow the microphone to talk to your assistant, then try again." });
      return;
    }
    await connect(false);
  }

  async function connect(retried: boolean) {
    const myAttempt = ++attempt.current;
    setPhase({ kind: "connecting", retrying: retried });
    let sdk: typeof import("@telnyx/webrtc");
    try {
      sdk = await import("@telnyx/webrtc");
    } catch {
      setPhase({ kind: "failed", why: "Couldn't load the calling library. Check your connection and try again." });
      return;
    }
    if (myAttempt !== attempt.current) return;

    const c = new sdk.TelnyxRTC({ anonymous_login: { target_type: "ai_assistant", target_id: assistantId } });
    client.current = c;
    let ready = false;
    let answered = false;
    timers.current.push(
      setTimeout(() => {
        if (!answered) loginFailed(myAttempt, retried);
      }, CONNECT_TIMEOUT_MS),
    );

    c.on("telnyx.ready", () => {
      if (myAttempt !== attempt.current) return;
      ready = true;
      call.current = c.newCall({
        destinationNumber: "",
        audio: true,
        video: false,
        remoteElement: audio.current ?? undefined,
      });
    });
    c.on("telnyx.error", () => {
      // Before the call connects this is almost always the login (LOGIN_FAILED): retry.
      if (!answered) loginFailed(myAttempt, retried);
    });
    c.on("telnyx.socket.error", () => {
      if (!ready) loginFailed(myAttempt, retried);
    });
    c.on("telnyx.notification", (n: INotification) => {
      if (myAttempt !== attempt.current || n.type !== "callUpdate" || !n.call) return;
      const state = n.call.state;
      if (state === "active" && !answered) {
        answered = true;
        clearTimers();
        const since = Date.now();
        setNow(since);
        setPhase({ kind: "connected", since });
        // The 5-minute cap, on top of the assistant's own time limit.
        timers.current.push(setTimeout(() => hangUp("Calls from the browser end after 5 minutes."), BROWSER_CALL_LIMIT_MS));
      } else if (state === "hangup" || state === "destroy") {
        if (answered) {
          teardown();
          setPhase((p) => (p.kind === "ended" ? p : { kind: "ended", why: "Call ended." }));
        } else {
          loginFailed(myAttempt, retried);
        }
      }
    });
    c.connect();
  }

  function hangUp(why = "Call ended.") {
    attempt.current++;
    const current = call.current;
    if (current) void current.hangup().catch(() => {});
    teardown();
    setMuted(false);
    setPhase({ kind: "ended", why });
  }

  function toggleMute() {
    const current = call.current;
    if (!current) return;
    current.toggleAudioMute();
    setMuted((m) => !m);
  }

  const busy = phase.kind === "mic" || phase.kind === "connecting" || phase.kind === "connected";
  const elapsed = phase.kind === "connected" ? Math.max(0, Math.floor((now - phase.since) / 1000)) : 0;

  return (
    <div className="browser-call" data-phase={phase.kind}>
      {/* The assistant's voice. */}
      <audio ref={audio} autoPlay />
      <div className="send-row">
        {phase.kind === "connected" ? (
          <>
            <button type="button" className="btn btn-primary" onClick={() => hangUp()}>
              Hang up
            </button>
            <button type="button" className="btn" onClick={toggleMute} aria-pressed={muted}>
              {muted ? "Unmute" : "Mute"}
            </button>
          </>
        ) : (
          <button type="button" className="btn" onClick={() => void start()} disabled={busy}>
            {phase.kind === "mic"
              ? "Allow the microphone…"
              : phase.kind === "connecting"
                ? "Connecting…"
                : phase.kind === "idle"
                  ? "Talk to it in your browser"
                  : "Talk again"}
          </button>
        )}
      </div>
      <p className="muted small" role="status" aria-live="polite">
        {phase.kind === "connected"
          ? `Connected · ${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")} of 5:00${muted ? " · muted" : ""}`
          : phase.kind === "connecting" && phase.retrying
            ? "Telnyx didn't let the call start. Trying again in 30 seconds…"
            : phase.kind === "ended" || phase.kind === "failed"
              ? phase.why
              : "Uses your microphone. Reaches only your assistant, never a phone number. Calls end after 5 minutes."}
      </p>
    </div>
  );
}
