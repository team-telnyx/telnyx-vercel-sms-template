---
name: telnyx-vercel-sms
description: Add a Telnyx US phone number (calls and texts) to a Vercel project through the Vercel Marketplace and wire up sending and receiving texts, and calls on numbers that have calling. Use when someone wants to send or receive SMS, or make or answer phone calls, from a Vercel or Next.js app, mentions Telnyx on Vercel, the Vercel integration `telnyx` or `telnyx/phone-number`, the TELNYX_* environment variables, or Telnyx webhooks, 10DLC or SMS delivery errors in a Vercel project.
---

# Telnyx calls and SMS on Vercel

The Telnyx integration on the Vercel Marketplace (slug `telnyx`, product `telnyx/phone-number`, shown as *SMS Phone Number (US)*) gives a Vercel project a US phone number that can send and receive SMS. Installing it creates a Telnyx account for the Vercel team. Billing is prepaid credit bought in Vercel.

Full guide for humans: https://vercel.telnyx.com/docs
Working example app: https://github.com/team-telnyx/telnyx-vercel-sms-template

## Know this before you start

- **US only.** US local numbers, and they can only text US numbers. No MMS or toll-free.
- **Calls only when `TELNYX_CONNECTION_ID` is set.** That's the number's Call Control app. Calls go to US and Canadian numbers and use the same OIDC token as texts. `TELNYX_CALLS_GO_TO` says who answers: your app's code, a Telnyx AI assistant (no code) or the user's phone. See [9. Calls](#9-calls). Without it, the number is SMS only.
- **Prepaid.** Credit is bought in Vercel, from $10. The number is $1.00 to activate, then $1.10 a month (includes $0.10 for SMS); texts, calls and 10DLC fees come out of the same balance. Calls: Your app from ~$0.005/min (received) or ~$0.007/min (placed); AI assistant ~$0.06/min; forwarding ~$0.012/min; declined calls free; US and Canada.
- **A person has to do two things.** Accept the terms and pay for credit in Vercel, then pass a one-time identity check (government photo ID and a selfie). You cannot do either for them. Tell the user when it is their turn and wait.
- **Texting US mobile phones needs 10DLC registration**, which takes about a week. Until then, sends to ordinary US mobiles fail. Receiving texts and texting other Telnyx numbers work straight away.
- **One Telnyx account per email address.** Each install creates a new Telnyx account under the Vercel team's email. If that address already has a Telnyx account, the integration retries with a plus-address of the same mailbox (`name+vercel-…@company.com`). Free email providers (Gmail, Outlook, Yahoo, iCloud and others) treat that as the same address, so for them the install stops. Linking an existing Telnyx account isn't supported yet.

## 1. Find and install with the Vercel CLI

Use a current CLI (`npm i -g vercel@latest`), signed in (`vercel login`), and run everything from the app's directory.

```sh
vercel link --yes                                # or: vercel link --yes --project <name> --scope <team>
vercel integration discover telnyx --format=json  # shows the product slug telnyx/phone-number
vercel integration add telnyx/phone-number --help # shows the plan and the metadata keys
vercel integration guide telnyx --framework nextjs
```

Install the product, connected to the linked project:

```sh
vercel integration add telnyx/phone-number --billing-plan telnyx-prepaid
```

Optional metadata, each as `--meta KEY=VALUE`:

| Key | What it does |
| --- | --- |
| `area_code` | A 3-digit US area code, like `415`. Leave it out to get any US number. |
| `webhook_url` | Your own https URL for incoming texts. Leave it out and the integration uses the connected project (see step 3). |
| `webhook_failover_url` | An https URL Telnyx tries if the main one fails. |

CLI 55 and older call these flags `--plan` and `-m`. Newer CLIs still accept those as deprecated aliases. Check `vercel integration add telnyx/phone-number --help` if a flag is refused.

The first install on a team needs a person in the browser, to accept the Telnyx terms and to buy credit (at least $10). The CLI can't do either:

- In an agent or other non-interactive shell, the CLI doesn't wait. It exits with `"status": "action_required"`, a `verification_uri` and a `next` command. Give the user the URL, wait until they say it's done, then run the `next` command.
- In an interactive terminal the user accepts the terms at the prompt, or in the browser the CLI opens (it waits up to 5 minutes). If credit still has to be bought, the CLI opens the setup page, prints "Additional setup required" and exits.
- Either way, confirm the resource exists afterwards with `vercel integration list --integration telnyx`. Then connect it (step 3) if it isn't connected, and run `vercel env pull`.

When the CLI provisions the resource itself, it also connects it to the linked project and runs `vercel env pull`. Pass `--no-connect` to skip both. Use `-e production -e preview` to connect only some environments; the default is all three.

## 2. The identity check (the user does this)

Telnyx assigns the phone number only after a one-time identity check. Ask the user to open the Telnyx dashboard:

```sh
vercel integration open telnyx          # add --json to print the sign-in link instead of opening a browser
```

There, a Vercel team admin selects **Start identity check** and follows the steps (photo of an ID, then a selfie, about 3 minutes). Most checks pass within minutes; a manual review can take up to 24 hours. When it passes, Telnyx assigns the number and adds `TELNYX_PHONE_NUMBER` to the resource, usually within a minute.

Check progress without the dashboard:

```sh
vercel integration list --integration telnyx       # find the resource name
vercel integration resource inspect <resource-name>
vercel env pull .env.local && grep -c TELNYX_PHONE_NUMBER .env.local   # 1 once the number is assigned
```

## 3. Connect a project and redeploy

If the resource isn't connected to the project yet (or you used `--no-connect`):

```sh
vercel integration resource connect <resource-name> [project] --yes
```

When a project is connected and no `webhook_url` was set, the integration points incoming texts at `https://<production domain>/api/telnyx/inbound` and sets `TELNYX_MESSAGING_WEBHOOK_URL`. So the inbound route must live at exactly `app/api/telnyx/inbound/route.ts` and must be deployed to production.

Environment variables only reach a deployment built after they were added. Redeploy after connecting, and again after the number is assigned:

```sh
vercel deploy --prod
```

## 4. Pull the variables for local work

```sh
vercel env pull .env.local
```

This pulls the Development environment. If you connected only some environments, add `--environment production` (or `preview`).

| Variable | What it is |
| --- | --- |
| `TELNYX_SERVICE_ACCOUNT_ID` | The number's Telnyx service account. Server code sends with the deployment's Vercel OIDC token for the audience `https://api.telnyx.com/v2/iam/service_accounts/<TELNYX_SERVICE_ACCOUNT_ID>` (`getVercelOidcToken({ audience })` from `@vercel/oidc`), straight to the Telnyx API: no exchange. It acts as the number's service account: send and read messages, and place and control calls when the number has calling. Not a secret. No Telnyx API key is stored in the project. |
| `TELNYX_TOKEN_URL` | Fallback: where server code exchanges the deployment's Vercel OIDC token for a short-lived Telnyx token (about an hour) for the same service account, with the same permissions. Not a secret. |
| `VERCEL_OIDC_TOKEN` | Written by `vercel env pull` for local work (valid 12 hours). On Vercel, read it with `getVercelOidcToken()` from `@vercel/oidc`. Never send it to the Telnyx API as is: only a token re-issued for the service-account audience above. |
| `TELNYX_PHONE_NUMBER` | The number to send from, in E.164 (`+1...`). Only present after the identity check. |
| `TELNYX_MESSAGING_PROFILE_ID` | Optional. The messaging profile the number belongs to. Not needed to send: Telnyx picks it from the `from` number, so don't pass `messaging_profile_id`. |
| `TELNYX_MESSAGING_WEBHOOK_URL` | Where Telnyx sends incoming texts and delivery receipts. Present once the number is assigned and a webhook is set (your `webhook_url`, or a connected project). |
| `TELNYX_PUBLIC_KEY` | Base64 Ed25519 public key for checking webhook signatures. Can arrive with the number rather than at install. |
| `TELNYX_CONNECTION_ID` | Only when the number has calling: its Call Control app, the `connection_id` for `POST /v2/calls`. Not a secret. |
| `TELNYX_VOICE_WEBHOOK_URL` | Only when the number has calling: where call events go, `https://<production domain>/api/telnyx/voice` for a connected project. Empty when calls don't go to the app. |
| `TELNYX_CALLS_GO_TO` | Only when the number has calling: who answers calls, `app`, `assistant`, `forward` or `nobody`. Unset means `app` when `TELNYX_CONNECTION_ID` is set. Outbound calls with `TELNYX_CONNECTION_ID` work in every mode. |
| `TELNYX_ASSISTANT_ID` | When calls go to the assistant: the Telnyx AI assistant's id. Not a secret. |
| `TELNYX_ASSISTANT_WEB_CALLS` | `on` when the user allowed browser calls to the assistant. Off by default. |
| `TELNYX_DASHBOARD_URL` | When present: a link that opens the Telnyx dashboard through Vercel sign-in. Append `?to=messaging` (10DLC registration) or `?to=verify` (identity check). Fine to show in a page; it still needs Vercel sign-in. |

Before the identity check passes, expect only `TELNYX_SERVICE_ACCOUNT_ID`, `TELNYX_TOKEN_URL` and `TELNYX_DASHBOARD_URL`, and maybe `TELNYX_PUBLIC_KEY`. Don't rename these or commit `.env.local`.

Numbers added before the switch to OIDC may still have `TELNYX_API_KEY`. If it's set, use it as the bearer token instead of exchanging; it disappears once the number is moved to OIDC.

## 5. Send a text

From a terminal, after `vercel env pull` (load the file first, for example `set -a; . ./.env.local; set +a`), get a token, then send. With `TELNYX_SERVICE_ACCOUNT_ID`, Vercel re-issues your OIDC token for the Telnyx audience:

```sh
TELNYX_TOKEN=$(curl -s -X POST https://oidc.vercel.com/~token \
  -H 'content-type: application/json' \
  -d "{\"token\":\"$VERCEL_OIDC_TOKEN\",\"aud\":\"https://api.telnyx.com/v2/iam/service_accounts/$TELNYX_SERVICE_ACCOUNT_ID\"}" \
  | jq -r .token)

curl -X POST https://api.telnyx.com/v2/messages \
  -H "Authorization: Bearer $TELNYX_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"from\":\"$TELNYX_PHONE_NUMBER\",\"to\":\"+14155550123\",\"text\":\"Hello from Vercel\"}"
```

Without `TELNYX_SERVICE_ACCOUNT_ID` (or if Telnyx answers 401 to that token), exchange at `TELNYX_TOKEN_URL` instead:

```sh
# The exchange accepts only tokens for the audience https://vercel.telnyx.com.
EXCHANGE_OIDC=$(curl -s -X POST https://oidc.vercel.com/~token \
  -H "Content-Type: application/json" \
  -d "{\"token\":\"$VERCEL_OIDC_TOKEN\",\"aud\":\"https://vercel.telnyx.com\"}" | jq -r .token)
TELNYX_TOKEN=$(curl -s -X POST "$TELNYX_TOKEN_URL" \
  -H "Authorization: Bearer $EXCHANGE_OIDC" \
  -H 'content-type: application/json' \
  -d "{\"phoneNumber\":\"$TELNYX_PHONE_NUMBER\"}" | jq -r .token)

curl -X POST https://api.telnyx.com/v2/messages \
  -H "Authorization: Bearer $TELNYX_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"from\":\"$TELNYX_PHONE_NUMBER\",\"to\":\"+14155550123\",\"text\":\"Hello from Vercel\"}"
```

The token endpoint answers `{ token, tokenType, expiresAt, phoneNumber }`, or `{ error: { code, message } }` with 401 (bad or expired OIDC token), 403 (this project isn't connected to the number in this environment), 409 (several numbers connected: pass `phoneNumber`) or 429 (too many requests). Reuse a token until a few minutes before `expiresAt`.

From Next.js, add a route handler. See [references/nextjs.md](references/nextjs.md) for the `getTelnyxToken()` helper and the full `app/api/send/route.ts`, with and without the `telnyx` npm package. Rules:

- Put your own auth in front of the send route. Anyone who can call it can spend the user's balance. The samples check a `SEND_API_SECRET` bearer token as a placeholder and refuse everything while it is unset.
- For a public demo page, the template's pattern needs no password: only text a phone that texted you first. The page shows a one-time code, the visitor texts it, the inbound webhook links that phone to the browser's session, and the send route reads the recipient from the session, never from the request. Add per-phone and daily limits. See [references/nextjs.md](references/nextjs.md).
- `to` must be a US number in E.164, like `+14155550123`.
- A 200 response means Telnyx queued the message, not that it was delivered. Keep `data.id` to check later.

## 6. Receive texts and verify webhooks

Telnyx POSTs JSON to `/api/telnyx/inbound` for incoming texts (`message.received`) and for delivery receipts on your sends (`message.sent`, then `message.finalized`). Every request is signed:

- Header `telnyx-signature-ed25519`: base64 Ed25519 signature.
- Header `telnyx-timestamp`: Unix seconds.
- Signed bytes: `${timestamp}|${rawBody}`, checked with `TELNYX_PUBLIC_KEY`.

The handler must:

1. Read the raw body with `await req.text()` before parsing. Verifying re-serialised JSON fails.
2. Reject a bad or missing signature, or a timestamp more than 5 minutes off, with 401.
3. Answer 2xx within 2 seconds. Otherwise Telnyx retries and then tries the failover URL.
4. Skip events whose `data.id` it has already handled. Retries can deliver an event twice.
5. `await` any reply it sends before returning. Vercel stops the function once the response is sent. Other work (writing to a store) can go in `after()` from `next/server`.
6. Never reply to STOP, START or HELP (or STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT, UNSTOP). Telnyx handles them on the messaging profile: it blocks or unblocks the sender, sends the confirmation itself, and sets `data.payload.autoresponse_type` on the inbound event. Later sends to a phone that sent STOP fail with **40300**.

The full verified handler is in [references/nextjs.md](references/nextjs.md). The incoming text is `data.payload.text` and the sender is `data.payload.from.phone_number`.

If the production deployment sits behind Vercel Deployment Protection, Telnyx can't reach the route. The production domain has to be public.

## 7. Check that it works

1. **Receive.** Ask the user to text the number from any phone, in any country. With the template, the text shows up on the home page within a couple of seconds. Otherwise, or if it doesn't, look for the request:
   ```sh
   vercel logs --environment production --since 30m
   ```
   A 200 on `/api/telnyx/inbound` means delivery and signature checks work. A 401 means the signature check failed (see errors below).
2. **Send.** Send to a US number. Before 10DLC approval, only other Telnyx numbers receive it; a US mobile won't.
3. **Check delivery** with the message id from the send response:
   ```sh
   curl https://api.telnyx.com/v2/messages/MESSAGE_ID \
     -H "Authorization: Bearer $TELNYX_TOKEN"
   ```
   `data.to[0].status` moves through `queued`, `sending`, `sent` to `delivered`. `sending_failed` or `delivery_failed` come with a code in `data.errors`. The same status arrives as `message.finalized` on the webhook.
4. **Balance**: `vercel integration balance telnyx`. When no auto-recharge threshold is set, the CLI can fail here with `TypeError: Cannot read properties of undefined` (seen on CLI 55 and 65). Then read the balance on the resource in Vercel, or in the Telnyx dashboard (`vercel integration open telnyx`).

## 8. 10DLC registration (to text US mobile phones)

US carriers only deliver texts from registered business numbers. The user registers in the Telnyx dashboard (`vercel integration open telnyx`, then **US registration**):

1. Register the brand: legal company name, EIN, address, website. $4.50 once, usually minutes.
2. Submit a campaign: use case, sample messages, how people opt in, opt-out and help replies. The monthly fee is shown before submitting.
3. Telnyx reviews it, usually in 1 to 3 business days (free). Then the carriers review it, about 3 more business days, and the campaign fee is charged.
4. Once approved, the number is added to the campaign automatically and can text US mobiles within minutes.

You can't register for the user, and code changes don't speed it up. Most rejections are about the website and the opt-in wording. Build and test with inbound texts and Telnyx-to-Telnyx sends while waiting.

## 9. Calls

Only when `TELNYX_CONNECTION_ID` is set.

### Calls: three ways

The user picks who answers in the Telnyx dashboard you open from Vercel (Integrations → Telnyx → Open in Telnyx): the number's **Calls go to**; the integration sets `TELNYX_CALLS_GO_TO`. Read it before writing call code:

| `TELNYX_CALLS_GO_TO` | Who answers | What you build |
| --- | --- | --- |
| `app` (or unset) | **Your Vercel app** (your code) (programmable calls, Call Control). Every call event comes to `/api/telnyx/voice`. | The webhook flow below. About $0.005 a minute. |
| `assistant` | **Telnyx AI assistant** (`TELNYX_ASSISTANT_ID`), no code. Telnyx runs the whole call; the app gets no events. Calls end after 10 minutes (5 while browser calls are on). | Nothing for incoming calls. The user edits the assistant in the Telnyx dashboard. About $0.06/min, billed per started minute. |
| `forward` | **Your phone.** Telnyx forwards to the user's mobile (US or Canada). Calls from that phone itself hear busy (no loops). Test from another phone. | Nothing for incoming calls. About $0.012/min while connected. |
| `nobody` | **Nobody.** Callers hear busy. | Nothing. Free. |

In every mode the app can still place calls with `TELNYX_CONNECTION_ID`. When calls don't go to the app, the Call Control app's webhook isn't yours, so pass `webhook_url: "https://<production domain>/api/telnyx/voice"` in `POST /v2/calls` to get that call's events. Answer every incoming call that reaches your route, whatever the deployment's `TELNYX_CALLS_GO_TO` says: Telnyx sends incoming calls there only in `app` mode, and the variable stays stale until the next deploy.

### Talk to the assistant from the browser

Only when `TELNYX_CALLS_GO_TO=assistant` and `TELNYX_ASSISTANT_WEB_CALLS=on`. Use `@telnyx/webrtc` (pin it, bundle it, and load it with `import()` on click so other pages don't ship it), with anonymous login to the assistant. No key and no token:

```ts
const { TelnyxRTC } = await import("@telnyx/webrtc");
const client = new TelnyxRTC({ anonymous_login: { target_type: "ai_assistant", target_id: assistantId } });
client.on("telnyx.ready", () => client.newCall({ destinationNumber: "", audio: true, video: false, remoteElement: audioEl }));
client.connect();
```

- **Billing warning.** Anyone with the page open can start a call billed to the user, about $0.06 a minute (each call billed for at least a minute), and Telnyx doesn't restrict which sites can. It's off by default; tell the user before they turn it on.
- Ask for the microphone first, hang up after 5 minutes, and show connected and ended states.
- Telnyx can refuse a new anonymous login (`LOGIN_FAILED`) for a minute or so right after a call: retry once after 30 s, then show "Try again in a minute".
- Browser calls reach only the assistant: never a phone number or 911. Don't build a browser dialer.

### Programmable calls (your app)

Calls use Call Control: Telnyx POSTs one signed event per step to `/api/telnyx/voice` (the same `TELNYX_PUBLIC_KEY` and signature check as texts), and your code answers 200 and sends commands with the same token as texts: the direct Vercel OIDC token for `https://api.telnyx.com/v2/iam/service_accounts/<TELNYX_SERVICE_ACCOUNT_ID>`, no API key. The route must live at exactly `app/api/telnyx/voice/route.ts`.

Place a call (Next.js, `telnyx` SDK):

```ts
import { getVercelOidcToken } from "@vercel/oidc";
import Telnyx from "telnyx";

const token = await getVercelOidcToken({
  audience: `https://api.telnyx.com/v2/iam/service_accounts/${process.env.TELNYX_SERVICE_ACCOUNT_ID}`,
});
const telnyx = new Telnyx({ apiKey: token, maxRetries: 0 });
const { data } = await telnyx.calls.dial({
  connection_id: process.env.TELNYX_CONNECTION_ID!,
  from: process.env.TELNYX_PHONE_NUMBER!,
  to: "+14155550123", // US or Canada only; never 911, 933 or N11
  timeout_secs: 30,
  time_limit_secs: 300,
});
// data.call_control_id: send commands to it as its events arrive at /api/telnyx/voice.
```

Answer with Telnyx AI (no assistant to create; Telnyx runs the conversation):

- `call.initiated` (`direction: "incoming"`): `telnyx.calls.actions.answer(id, { client_state })`.
- `call.answered`: `telnyx.calls.actions.gatherUsingAI(id, { greeting, parameters: <JSON Schema of the fields to collect>, voice: "AWS.Polly.Joanna-Neural" })`.
- `call.ai_gather.ended`: the answers are in `data.payload.result`, the transcript in `data.payload.message_history`. Speak a reply with `speak`, then `hangup` on `call.speak.ended`.

Rules, on top of the webhook rules in step 6:

- `await` every command before returning. Vercel stops the function once the response is sent. Export `maxDuration = 30`.
- Keep where the call is in `client_state` (base64 JSON). Each event is a new invocation; Telnyx sends the last `client_state` back.
- Dedupe on `data.id`, and pass it as `command_id` so Telnyx ignores a repeated command.
- Put your own auth in front of any route that dials. For a public page, dial only a phone that called or texted the page's code first, and cap calls per phone and per day. The template does this in `app/api/call/route.ts`.
- **911:** like every Telnyx number, this number can call emergency services, and that can't be turned off. It has no registered emergency (E911) address, so emergency services won't get your location: don't rely on it for emergencies. Under Telnyx policy each 911 call from a number without an address incurs a fee ($100 in the US). Never dial 911 to test. Never dial 911, 933 or other N11 numbers from code. See https://support.telnyx.com/en/articles/8712528-dialing-emergency-services.
- **Consent.** The TCPA needs prior consent for calls with an artificial or prerecorded voice, AI voices included. Recording needs every party's consent in some states; this pattern records nothing.
- **Streaming audio** to your own WebSocket on Vercel stops at the function's maximum duration (300 s on Hobby, 800 s on Pro). Prefer Telnyx AI (`gather_using_ai`, or `ai_assistant_start` with an assistant) for conversations.

## Common errors

| What you see | Cause | Fix |
| --- | --- | --- |
| `TELNYX_*` variables missing in the app | Resource not connected, or the deployment predates them | `vercel integration resource connect <resource-name> --yes`, then `vercel deploy --prod`. Locally, `vercel env pull .env.local` again. |
| Only `TELNYX_SERVICE_ACCOUNT_ID`, `TELNYX_TOKEN_URL` and `TELNYX_DASHBOARD_URL` (and maybe `TELNYX_PUBLIC_KEY`) present | Identity check not passed yet | User completes it via `vercel integration open telnyx`, then redeploy. |
| Send accepted, then `message.finalized` or the status check shows code **40010** (Not 10DLC registered), **47000**, or **40300** with registration wording | Sending to a US mobile before the 10DLC campaign is approved. Telnyx documents this failure under more than one code, so match the code and the error text | Expected until approval. See 10DLC above. |
| Send refused with **40300** "Blocked due to STOP message" | The phone texted STOP to the number | Don't retry. The phone opts back in by texting START. |
| Send refused with **40309** (Invalid destination region) or **40306** (Alpha sender not configured) | Destination is outside the US | Only US numbers can be texted. Validate `to` as `+1` and 10 digits before sending. |
| HTTP **403** from `TELNYX_TOKEN_URL` (`not_connected`) | This project isn't connected to the number in the environment it runs in | Connect it for that environment (`vercel integration resource connect <resource-name> --yes`), then redeploy. |
| HTTP **401** from `TELNYX_TOKEN_URL` | The Vercel OIDC token is missing or expired | On Vercel, read it per request with `getVercelOidcToken()`. Locally, run `vercel env pull .env.local` again (it lasts 12 hours). |
| HTTP **403** from the Telnyx API | The token only allows messages (and calls when the number has calling). Numbers, profiles, billing and other endpoints are refused | Use the API only for `/v2/messages` (and `/v2/calls`). Manage everything else in the Telnyx dashboard or in Vercel. |
| HTTP **401** from the Telnyx API with the direct token (`TELNYX_SERVICE_ACCOUNT_ID`) | Telnyx doesn't accept this project's token: the audience isn't exactly `https://api.telnyx.com/v2/iam/service_accounts/<TELNYX_SERVICE_ACCOUNT_ID>`, the token expired, the project was connected in the last few minutes, or it isn't connected to the number in this environment | Check the audience; connect the number for this environment; meanwhile fall back to `TELNYX_TOKEN_URL` (the template does). |
| HTTP **401** from the Telnyx API | The short-lived token expired or was revoked, or an old `TELNYX_API_KEY` was revoked | Get a fresh Vercel OIDC token (direct) and retry once; if it still fails, fall back to `TELNYX_TOKEN_URL`. If an old `TELNYX_API_KEY` is still set, redeploy so the project picks up the current variables. |
| `/api/telnyx/inbound` answers 401 | `TELNYX_PUBLIC_KEY` missing from this deployment, body parsed before verifying, or the request isn't from Telnyx | Redeploy after connecting. Verify against the raw `req.text()` body. |
| No inbound requests at all | Route not at `app/api/telnyx/inbound`, not deployed to production, production protected, or a custom `webhook_url` points elsewhere | Check `TELNYX_MESSAGING_WEBHOOK_URL` (after `vercel env pull`) and deploy the route to production. |
| Install stops: "There's already a Telnyx account for …" | The team email (a free email provider, so no plus-address) already has a Telnyx account | A known limitation. Linking an existing Telnyx account isn't supported yet. |
| HTTP **403**, code **10010**, detail **D24** "Maximum destination rate limit exceeded" on `/v2/calls` | The destination is above the per-minute rate cap | Only US and Canadian numbers can be called. |
| HTTP **403** on `/v2/calls` or a call command | Calling isn't enabled for the number's token yet | Nothing to fix in code. Once Telnyx enables it, the same token works without a redeploy. If it persists, contact support. |
| No requests on `/api/telnyx/voice` | `TELNYX_CONNECTION_ID` missing (the number has no calling), the route isn't at that path or isn't deployed to production, or production is protected | Check `TELNYX_VOICE_WEBHOOK_URL` after `vercel env pull`, and deploy the route to production. |
| Sends stop working | Prepaid balance reached $0 | Add funds or set auto-recharge on the resource in Vercel. |
| `connect` fails with a variable name conflict | The project already has a variable with the same name | Remove the old one with `vercel env rm`, or connect with `--prefix`, and update the code to match. |

## Gotchas for live demo pages

- Vercel Runtime Cache (`getCache` from `@vercel/functions`) is a zero-setup place for a short-lived message feed, but it is per environment and per region. A preview deployment never sees the production webhook's messages, and a Pro project in several regions can split the feed.
- On Hobby, every project in the team shares one Runtime Cache and its monthly read and write allowance. When that runs out, the cache pauses until the next period. Poll gently (pause hidden tabs, slow down, stop after a while) and namespace keys.
- The cache's default key hash is 32-bit, and an entry's name defaults to the raw key, which shows in Observability. Hash keys yourself (SHA-256) and pass a `name` without phone numbers.
- `after()` throws outside a Next.js request, so unit tests must mock `next/server`.

## Limits

- US local numbers only, texting US numbers only. Calls (when `TELNYX_CONNECTION_ID` is set) go to US and Canadian numbers. No MMS, toll-free or short codes.
- One prepaid balance per installation, shared by all its numbers. Refunds of unused credit go through `support@telnyx.com`.
- The short-lived Telnyx token can only send and read messages (and control calls, when the number has calling), and lasts about an hour.
- Each number has its own inbound destination: the first project connected to it with Production, unless you set `webhook_url` or choose another project or URL on the number in the Telnyx dashboard.
- Deleting the resource releases the number for good. Uninstalling closes the Telnyx account.

Support: open Telnyx from the integration in Vercel, go to **Support**, select **Copy support details** and email `support@telnyx.com`. 10DLC questions: `10dlcquestions@telnyx.com`.
