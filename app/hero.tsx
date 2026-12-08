"use client";
import { useState } from "react";
import { pingText } from "@/lib/format";
import type { SessionInfo } from "./types";

export function Hero({
  number,
  formatted,
  session,
  voice = false,
}: {
  number: string;
  formatted: string;
  session: SessionInfo | null;
  /** Calling is set up: lead with "Call", because US texting waits for registration and calls don't. */
  voice?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const ping = session ? pingText(session.code) : null;

  async function copy() {
    try {
      await navigator.clipboard.writeText(number);
    } catch {
      // Older browsers: select the number so it can be copied by hand.
      const el = document.getElementById("hero-number");
      if (el) window.getSelection()?.selectAllChildren(el);
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <section className="card hero" aria-labelledby="hero-label">
      <div className="hero-main">
        <p id="hero-label" className="eyebrow">
          Your Telnyx number
        </p>
        <h1 id="hero-number" className="hero-number">
          {voice ? "Call " : null}
          {formatted}
        </h1>
        {voice ? (
          <p className="hero-line">
            From your phone. Telnyx AI answers, and the call shows up here as it happens. You can text it too; texts to
            US mobiles start once your number is registered.
          </p>
        ) : (
          <p className="hero-line">Text it from your phone. The message shows up here in a second.</p>
        )}
        <div className="actions">
          {voice ? (
            <a className="btn btn-primary" href={`tel:${number}`}>
              Call
            </a>
          ) : null}
          <button type="button" className="btn btn-copy" onClick={copy}>
            <span aria-live="polite">{copied ? "Copied" : "Copy number"}</span>
          </button>
          <a className="btn btn-sms" href={session?.smsHref ?? `sms:${number}`}>
            {voice ? "Text instead" : "Open Messages"}
          </a>
        </div>
        {voice && !session?.paired && session?.callCode ? (
          <p className="code-line">
            When it answers, key in <b className="mono">{session.callCode}</b> to link this page to your phone.
          </p>
        ) : null}
        <p className="code-line">
          {session?.paired ? (
            <>
              Linked to your phone <b>{session.paired.last4}</b>
            </>
          ) : ping ? (
            <>
              Your code is <b className="mono">{ping}</b>. It links this page to your phone.
            </>
          ) : (
            <span className="muted">Getting your code…</span>
          )}
        </p>
      </div>
      {session ? (
        <figure className="qr">
          {/* A data URI from our own server-rendered SVG: no extra request, real alt text. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`data:image/svg+xml;utf8,${encodeURIComponent(session.qrSvg)}`} alt={session.qrAlt} width={132} height={132} />
          <figcaption>Scan to text from your phone</figcaption>
        </figure>
      ) : (
        <div className="qr qr-placeholder" aria-hidden="true" />
      )}
    </section>
  );
}
