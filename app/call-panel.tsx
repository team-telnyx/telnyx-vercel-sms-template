"use client";
import { useState } from "react";
import { relativeTime } from "@/lib/format";
import { BrowserCall } from "./browser-call";
import type { CallsConfig, CallsGoTo, PublicItem, SessionInfo } from "./types";

/** Who answers calls to your number, in one line. */
function CallsGoToLine({ mode, dashboardHref }: { mode: CallsGoTo; dashboardHref: string }) {
  switch (mode) {
    case "app":
      return (
        <p className="muted small calls-mode">
          This call is handled by your app&apos;s code: <code>app/api/telnyx/voice/route.ts</code>
        </p>
      );
    case "assistant":
      return (
        <p className="calls-mode">
          Calls are answered by your Telnyx AI assistant (no code). Calls end after 10 minutes (5 while browser calls
          are on).{" "}
          <a className="link" href={dashboardHref}>
            Change it in the Telnyx dashboard
          </a>
          : open the number, then Calls.
        </p>
      );
    case "forward":
      return (
        <p className="calls-mode">
          Calls ring your phone. To test, call from a different phone: calls from your forwarding phone hear busy.
        </p>
      );
    case "nobody":
      return <p className="calls-mode">Incoming calls hear busy (Calls go to: Nobody).</p>;
  }
}

type CallReply = { id?: string; error?: string };

async function postCall(body: Record<string, string>): Promise<CallReply> {
  try {
    const res = await fetch("/api/call", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as CallReply;
    return res.ok ? json : { error: json.error ?? `The server returned HTTP ${res.status}.` };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

const STATUS: Record<NonNullable<PublicItem["call"]>["status"], [tone: string, label: string]> = {
  ringing: ["pending", "Ringing…"],
  listening: ["ok", "Talking to Telnyx AI"],
  summary: ["ok", "Wrapping up"],
  ended: ["ok", "Ended ✓"],
  missed: ["warn", "Not answered"],
};

/**
 * The newest call, live: status for everyone (number masked), and the
 * transcript and what the AI gathered for the browser linked to that phone.
 * Below it, "Call me back" for the linked phone.
 */
export function CallPanel(props: {
  calls: CallsConfig;
  /** Your number in E.164, for the "Call your assistant" link. */
  number: string;
  items: PublicItem[];
  paired: SessionInfo["paired"];
  hasPassword: boolean;
  now: number;
  onCalled: () => void;
}) {
  const call = props.items.find((i) => i.kind === "call" && i.call);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function callMe() {
    setBusy(true);
    const r = await postCall({});
    setError(r.error ?? null);
    setBusy(false);
    props.onCalled();
  }

  const { mode, canCallOut, browserAssistantId, dashboardHref } = props.calls;
  const appAnswers = mode === "app";

  return (
    <section className="card send" aria-labelledby="call-title">
      <h2 id="call-title">Calls</h2>
      <CallsGoToLine mode={mode} dashboardHref={dashboardHref} />
      {mode === "assistant" ? (
        <div className="send-row">
          <a className="btn btn-primary" href={`tel:${props.number}`}>
            Call your assistant
          </a>
        </div>
      ) : null}
      {browserAssistantId ? <BrowserCall assistantId={browserAssistantId} /> : null}
      {call?.call ? (
        <div className="call-card" aria-live="polite">
          <div className="meta">
            <span>
              {call.dir === "in" ? `Call from ${call.last4}` : `Call to ${call.last4}`} · {relativeTime(call.at, props.now)}
            </span>
            <span className={`chip chip-${STATUS[call.call.status][0]}`}>{STATUS[call.call.status][1]}</span>
          </div>
          {call.mine && call.call.transcript?.length ? (
            <ol className="thread" aria-label="Transcript">
              {call.call.transcript.map((t, n) => (
                <li key={n} className={`msg ${t.role === "assistant" ? "msg-out" : "msg-in"}`}>
                  <div className="bubble">{t.text}</div>
                </li>
              ))}
            </ol>
          ) : null}
          {call.mine && call.call.result && (call.call.result.name || call.call.result.reason) ? (
            <dl className="call-result">
              {call.call.result.name ? (
                <>
                  <dt>Name</dt>
                  <dd>{call.call.result.name}</dd>
                </>
              ) : null}
              {call.call.result.reason ? (
                <>
                  <dt>Reason</dt>
                  <dd>{call.call.result.reason}</dd>
                </>
              ) : null}
            </dl>
          ) : !call.mine && appAnswers ? (
            <p className="muted small">Key in this page&apos;s code during the call to see what was said here.</p>
          ) : null}
        </div>
      ) : appAnswers ? (
        <p className="muted">Waiting for your first call…</p>
      ) : null}

      {canCallOut ? (
        <>
          {appAnswers ? null : (
            <p className="muted small calls-mode">
              &quot;Call me back&quot; is placed and handled by your app&apos;s code: <code>app/api/telnyx/voice/route.ts</code>
            </p>
          )}
          <div className="send-row call-me">
            <button type="button" className="btn btn-primary" onClick={callMe} disabled={!props.paired?.canCall || busy}>
              {busy ? "Calling…" : props.paired ? `Call me back at ${props.paired.last4}` : "Call me back"}
            </button>
          </div>
          {!props.paired ? (
            <p className="muted small">
              {appAnswers ? "Call or text" : "Text"} your number with this page&apos;s code first. Then this page can call that
              phone.
            </p>
          ) : !props.paired.canCall ? (
            <p className="muted small">This page only calls US and Canadian numbers. Your phone is {props.paired.last4}.</p>
          ) : null}
          {error ? (
            <p className="notice" role="alert">
              {error}
            </p>
          ) : null}
          {props.hasPassword ? <PasswordCall onCalled={props.onCalled} /> : null}
        </>
      ) : (
        <p className="muted small">
          To place calls from this page, connect the number to this project in Vercel (it sets{" "}
          <code>TELNYX_CONNECTION_ID</code>) and redeploy.
        </p>
      )}
    </section>
  );
}

/** Optional: call any US or Canadian number, only when CALL_FORM_PASSWORD is set on the project. */
function PasswordCall({ onCalled }: { onCalled: () => void }) {
  const [to, setTo] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<CallReply | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setReply(await postCall({ to, password }));
    setBusy(false);
    onCalled();
  }

  return (
    <details className="any-number">
      <summary>Call any US or Canadian number</summary>
      <form className="stack" onSubmit={submit}>
        <p className="muted small">
          This password is the <code>CALL_FORM_PASSWORD</code> environment variable on your Vercel project. Only call
          people who asked you to.
        </p>
        <label>
          To
          <input placeholder="+14155550123" inputMode="tel" autoComplete="off" value={to} onChange={(e) => setTo(e.target.value)} required />
        </label>
        <label>
          Password
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        <button type="submit" className="btn" disabled={busy}>
          {busy ? "Calling…" : "Call"}
        </button>
      </form>
      {reply ? (
        <p className={reply.error ? "notice" : "muted small"} role="status">
          {reply.error ?? "Calling. The call shows above."}
        </p>
      ) : null}
    </details>
  );
}
