import type { CallsGoTo } from "@/lib/voice";
import type { FeedResponse, PublicItem } from "./api/feed/route";

export type { CallsGoTo, FeedResponse, PublicItem };

export type SessionInfo = {
  code: string | null;
  /** The 4-digit code a caller keys in. Only when calling is set up. */
  callCode?: string | null;
  expiresAt: number | null;
  smsHref: string;
  qrSvg: string;
  qrAlt: string;
  paired: { last4: string; canSend: boolean; canCall?: boolean } | null;
};

/** The result of the last send from this page, for the delivery timeline. */
export type SendResult = { id?: string; error?: string; at: number };

/** How this number's calls work, from the environment. Absent: the SMS-only page. */
export type CallsConfig = {
  /** Who answers incoming calls (TELNYX_CALLS_GO_TO). */
  mode: CallsGoTo;
  /** TELNYX_CONNECTION_ID is set: "Call me back" can place calls. */
  canCallOut: boolean;
  /** The assistant visitors may talk to from the browser, when web calls are on. */
  browserAssistantId: string | null;
  /** Where to change who answers calls: the Telnyx dashboard. */
  dashboardHref: string;
};
