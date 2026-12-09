/**
 * The home page in each calls mode (TELNYX_CALLS_GO_TO), the browser-call
 * gate, and proof that SMS-only and voice-app pages didn't change.
 *
 * The *-before.html fixtures are the page rendered before calls modes
 * existed (template 7a9e535), with the same environment.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { generateMetadata } from "@/app/layout";
import Home from "@/app/page";
import { browserCallAssistantId, callsGoTo } from "@/lib/voice";

const BASE = {
  TELNYX_TOKEN_URL: "https://x/t",
  TELNYX_PHONE_NUMBER: "+13125550100",
  TELNYX_PUBLIC_KEY: "k",
  TELNYX_MESSAGING_WEBHOOK_URL: "https://a/api/telnyx/inbound",
  VERCEL_ENV: "production",
};
const VOICE_APP = { TELNYX_CONNECTION_ID: "cc1", TELNYX_VOICE_WEBHOOK_URL: "https://a/api/telnyx/voice" };
const ASSISTANT = { ...VOICE_APP, TELNYX_CALLS_GO_TO: "assistant", TELNYX_ASSISTANT_ID: "assistant-123", TELNYX_VOICE_WEBHOOK_URL: "" };

function render(env: Record<string, string>): string {
  vi.unstubAllEnvs();
  for (const [k, v] of Object.entries({ ...BASE, ...env })) vi.stubEnv(k, v);
  return renderToStaticMarkup(<Home />);
}
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const BROWSER_BUTTON = "Talk to it in your browser";

afterEach(() => vi.unstubAllEnvs());

describe("calls modes: lib/voice", () => {
  it("callsGoTo: the env value, else app with a Call Control app, else null (SMS only)", () => {
    expect(callsGoTo({})).toBeNull();
    expect(callsGoTo({ TELNYX_CONNECTION_ID: "cc" })).toBe("app");
    for (const m of ["app", "assistant", "forward", "nobody"]) {
      expect(callsGoTo({ TELNYX_CALLS_GO_TO: m })).toBe(m);
      expect(callsGoTo({ TELNYX_CALLS_GO_TO: m, TELNYX_CONNECTION_ID: "cc" })).toBe(m);
    }
    expect(callsGoTo({ TELNYX_CALLS_GO_TO: " Assistant " })).toBe("assistant");
    expect(callsGoTo({ TELNYX_CALLS_GO_TO: "phone", TELNYX_CONNECTION_ID: "cc" })).toBe("app");
    expect(callsGoTo({ TELNYX_CALLS_GO_TO: "" })).toBeNull();
  });

  it("browser calls only for the assistant, with TELNYX_ASSISTANT_WEB_CALLS=on and an assistant id", () => {
    const on = { TELNYX_CALLS_GO_TO: "assistant", TELNYX_ASSISTANT_ID: "a1", TELNYX_ASSISTANT_WEB_CALLS: "on" };
    expect(browserCallAssistantId(on)).toBe("a1");
    expect(browserCallAssistantId({ ...on, TELNYX_ASSISTANT_WEB_CALLS: "off" })).toBeNull();
    expect(browserCallAssistantId({ ...on, TELNYX_ASSISTANT_WEB_CALLS: "" })).toBeNull();
    expect(browserCallAssistantId({ ...on, TELNYX_ASSISTANT_WEB_CALLS: "true" })).toBeNull();
    expect(browserCallAssistantId({ ...on, TELNYX_ASSISTANT_ID: "" })).toBeNull();
    for (const m of ["app", "forward", "nobody", ""]) expect(browserCallAssistantId({ ...on, TELNYX_CALLS_GO_TO: m })).toBeNull();
  });
});

describe("calls modes: the page", () => {
  it("SMS-only page is byte-for-byte unchanged without the calling variables", () => {
    expect(render({})).toBe(fixture("page-sms-before.html"));
  });

  it("voice-app page is unchanged apart from saying your code answers", () => {
    const before = fixture("page-voice-app-before.html")
      .replace(
        "From your phone. Telnyx AI answers, and the call shows up here as it happens.",
        "From your phone. Your app&#x27;s code answers, with Telnyx AI doing the talking, and the call shows up here as it happens.",
      )
      .replace(
        '<h2 id="call-title">Calls</h2>',
        '<h2 id="call-title">Calls</h2><p class="muted small calls-mode">This call is handled by your app&#x27;s code: <code>app/api/telnyx/voice/route.ts</code></p>',
      );
    expect(render(VOICE_APP)).toBe(before);
    expect(render({ ...VOICE_APP, TELNYX_CALLS_GO_TO: "app" })).toBe(before);
  });

  it("assistant: Telnyx answers, no code; call button; Call me back via your code", () => {
    const html = render(ASSISTANT);
    expect(html).toContain("Calls are answered by your Telnyx AI assistant (no code).");
    expect(html).toContain("Change it in the Telnyx dashboard</a>: open the number, then Calls.");
    expect(html).toContain("Calls end after 10 minutes (5 while browser calls are on).");
    expect(html).toContain('href="tel:+13125550100">Call your assistant</a>');
    expect(html).toContain("Your Telnyx AI assistant answers: Telnyx runs the whole call, no code.");
    expect(html).toContain("Call me back</button>");
    expect(html).toContain("&quot;Call me back&quot; is placed and handled by your app&#x27;s code");
    expect(html).not.toContain("This call is handled by your app");
    expect(html).not.toContain("Waiting for your first call");
    expect(html).not.toContain(BROWSER_BUTTON);
  });

  it("forward: calls ring your phone; Call me back stays", () => {
    const html = render({ ...VOICE_APP, TELNYX_CALLS_GO_TO: "forward" });
    expect(html).toContain("Calls ring your phone. To test, call from a different phone: calls from your forwarding phone hear busy.");
    expect(html).toContain("From another phone: calls to this number ring your phone. Calls from your forwarding phone itself hear busy.");
    expect(html).toContain("Call me back</button>");
    expect(html).not.toContain(BROWSER_BUTTON);
  });

  it("nobody: calls are off; texting leads; Call me back stays", () => {
    const html = render({ ...VOICE_APP, TELNYX_CALLS_GO_TO: "nobody" });
    expect(html).toContain("Incoming calls hear busy (Calls go to: Nobody).");
    expect(html).toContain("Text it from your phone.");
    expect(html).not.toContain('href="tel:');
    expect(html).toContain("Call me back</button>");
  });

  it("a mode without TELNYX_CONNECTION_ID: shows who answers, no Call me back", () => {
    const html = render({ TELNYX_CALLS_GO_TO: "forward" });
    expect(html).toContain("Calls ring your phone.");
    expect(html).not.toContain("Call me back</button>");
    expect(html).toContain("TELNYX_CONNECTION_ID");
  });

  it("browser call button: assistant mode with web calls on only", () => {
    expect(render({ ...ASSISTANT, TELNYX_ASSISTANT_WEB_CALLS: "on" })).toContain(BROWSER_BUTTON);
    expect(render({ ...ASSISTANT, TELNYX_ASSISTANT_WEB_CALLS: "off" })).not.toContain(BROWSER_BUTTON);
    expect(render(ASSISTANT)).not.toContain(BROWSER_BUTTON);
    expect(render({ ...VOICE_APP, TELNYX_ASSISTANT_ID: "a1", TELNYX_ASSISTANT_WEB_CALLS: "on" })).not.toContain(BROWSER_BUTTON);
    expect(render({ TELNYX_ASSISTANT_ID: "a1", TELNYX_ASSISTANT_WEB_CALLS: "on" })).toBe(fixture("page-sms-before.html"));
  });
});

describe("calls modes: the browser tab title", () => {
  it("says calls only when the number has calling; SMS-only keeps its title", () => {
    vi.stubEnv("TELNYX_CONNECTION_ID", "");
    vi.stubEnv("TELNYX_CALLS_GO_TO", "");
    expect(generateMetadata().title).toBe("Telnyx SMS on Vercel");
    vi.stubEnv("TELNYX_CONNECTION_ID", "cc1");
    expect(generateMetadata().title).toBe("Telnyx calls and SMS on Vercel");
    vi.stubEnv("TELNYX_CONNECTION_ID", "");
    vi.stubEnv("TELNYX_CALLS_GO_TO", "assistant");
    expect(generateMetadata().title).toBe("Telnyx calls and SMS on Vercel");
  });
});

describe("browser call: the SDK loads only on click", () => {
  const src = (f: string) => readFileSync(new URL(`../app/${f}`, import.meta.url), "utf8");
  it("no file imports @telnyx/webrtc at load time; browser-call.tsx imports it dynamically", () => {
    for (const f of ["page.tsx", "live-demo.tsx", "call-panel.tsx", "hero.tsx", "browser-call.tsx"]) {
      const staticImports = src(f).match(/^import\s+(?!type\b)[^;]*["']@telnyx\/webrtc["']/gm);
      expect(staticImports, f).toBeNull();
    }
    expect(src("browser-call.tsx")).toContain('await import("@telnyx/webrtc")');
    expect(src("browser-call.tsx")).toContain('target_type: "ai_assistant"');
    expect(src("browser-call.tsx")).toContain('destinationNumber: ""');
  });
});
