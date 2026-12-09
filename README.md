# Telnyx calls and SMS on Vercel

A small Next.js app for a Telnyx phone number bought through the [Vercel Marketplace](https://vercel.com/marketplace/telnyx). Deploy it, verify your identity, and text your number: the message shows up on the home page in a second, and you can text your phone back from the page. It receives texts and delivery receipts on a signed webhook and replies **PONG** to **PING**.

When your number has calling (`TELNYX_CONNECTION_ID` is set), the page leads with a call instead. You choose who answers in the Telnyx dashboard: **your app's code** (programmable calls: this app answers, Telnyx AI talks, and the call and its transcript show up on the page), **your Telnyx AI assistant** (Telnyx runs the whole call, no code) or **your phone**. **Call me back** rings your phone whichever you pick. Calls work as soon as the number exists, while texts to US mobiles wait for registration. See [Calls](#calls).

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fteam-telnyx%2Ftelnyx-vercel-sms-template&project-name=telnyx-vercel-sms-template&repository-name=telnyx-vercel-sms-template&products=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22telnyx%22%2C%22productSlug%22%3A%22phone-number%22%2C%22protocol%22%3A%22other%22%7D%5D)

The button clones this repo and adds the Telnyx *SMS Phone Number (US)* product to the new project. There's nothing else to fill in.

The full setup guide, including costs, 10DLC registration, support and uninstalling, is at [vercel.telnyx.com/docs](https://vercel.telnyx.com/docs).

## Set it up with a coding agent

This repo has an agent skill, [`skills/telnyx-vercel-sms`](skills/telnyx-vercel-sms/SKILL.md), that covers installing with the Vercel CLI, the environment variables, sending, receiving, 10DLC and common errors. Install it into your project with:

```sh
npx skills add team-telnyx/telnyx-vercel-sms-template --skill telnyx-vercel-sms
```

Then paste this prompt into your coding agent:

```text
Add a Telnyx US phone number (calls and texts) to this project using the Vercel CLI.

1. Use the telnyx-vercel-sms skill. If it isn't installed, run
   `npx skills add team-telnyx/telnyx-vercel-sms-template --skill telnyx-vercel-sms`
   or read https://github.com/team-telnyx/telnyx-vercel-sms-template/blob/main/skills/telnyx-vercel-sms/SKILL.md
2. Find the integration with `vercel integration discover telnyx` and check the
   plan and options with `vercel integration add telnyx/phone-number --help`.
3. Link this directory with `vercel link`, then run
   `vercel integration add telnyx/phone-number --billing-plan telnyx-prepaid`
   (CLI 55 and older call the flag `--plan`: use `--plan telnyx-prepaid` if
   `--billing-plan` is refused). If the CLI stops with a link to accept terms
   or add credit, give me the link, wait for me, then run the next command it
   suggests.
4. Ask me to complete the identity check (`vercel integration open telnyx`) and wait
   until TELNYX_PHONE_NUMBER is set.
5. Make sure the number is connected to this project, run `vercel env pull .env.local`,
   and read `vercel integration guide telnyx --framework nextjs`.
6. Add a send route protected by auth, and a signed inbound route at
   app/api/telnyx/inbound, as the skill describes. Deploy to production, then help me
   check that sending and receiving work.
```

The agent can't accept the terms, pay or do the identity check for you. It will stop and ask when it's your turn.

## Before you start

- **US only.** Numbers are US local numbers, and they can only send to US numbers.
- **Prepaid balance.** You add funds in Vercel, starting at $10. Your prepaid balance pays for the number ($1.00 to activate, then $1.10 a month including SMS, with the first month prorated), for messages, calls and US messaging registration fees, all at public Telnyx rates. For a refund, contact Telnyx support.
- **Identity check.** Telnyx creates an account for your Vercel team. Before Telnyx assigns a phone number, a Vercel team admin completes a one-time identity check with a government photo ID and a selfie. Onfido runs the check for Telnyx. Most checks finish within a few minutes, and some take up to 24 hours.
- **US messaging registration.** Texts to US mobile phones need a registered brand and campaign (10DLC). Receiving texts works straight away. See [Costs and timing](https://vercel.telnyx.com/docs).

## Run it

1. Select **Deploy**. Add Telnyx on the *Pay as you go* plan and add funds.
2. Open the deployed site and select **Open Telnyx** to complete the identity check. When it passes, Vercel adds your number to the project.
3. Redeploy the project from the **Deployments** tab so it picks up the new variables.
4. Scan the QR code or tap **Open Messages**, and send the text. It appears on the page, and the app replies PONG (to US phones only; texts from other countries still pair and show up).

Until your US messaging campaign is approved, texts to US mobile phones are held by the carrier. The page shows them that way, with a **Register for US texting** button that opens **US registration** in Telnyx.

To add Telnyx to an existing project, add it from the Marketplace and connect the phone number to your project. Then copy `app/api/telnyx/inbound/route.ts` and `lib/telnyx.ts` into your app (and, for calls, `app/api/telnyx/voice/route.ts` and `lib/voice.ts`).

## How sending is protected

**No API key is stored in your project.** Each time it needs to call Telnyx, `lib/telnyx.ts` uses the deployment's Vercel OIDC token (`getVercelOidcToken()` from `@vercel/oidc`):

- **Directly**, when `TELNYX_SERVICE_ACCOUNT_ID` is set: the token is addressed to your number's Telnyx service account (`audience: "https://api.telnyx.com/v2/iam/service_accounts/<TELNYX_SERVICE_ACCOUNT_ID>"`) and sent to the Telnyx API as is. Telnyx accepts it only from a project connected to the number, in an environment it's connected for. It acts as your number's own Telnyx service account: it can send and read messages and, when the number has calling, place and control calls. Nothing else (numbers, billing, account settings).
- **Exchanged** otherwise, or if Telnyx refuses the direct token (for example right after you connect a project): a token addressed to `https://vercel.telnyx.com` is exchanged at `TELNYX_TOKEN_URL` for a short-lived Telnyx token. It's for the same service account as the direct token, so it can do the same things (messages, and calls when the number has calling). It lasts about an hour and only works for a project connected to the number in that environment. The app keeps it in memory and gets a new one 5 minutes before it expires. That exchange token is only sent to `TELNYX_TOKEN_URL`, never to the Telnyx API.

The send form has no password, and it's still safe on a public URL:

- **It only texts a phone that texted first.** The page shows a one-time code (`PING 4F7K`). When a phone texts that code to your number, the webhook links the phone to that browser. The send route reads the recipient from the browser's session, never from the request, so a visitor can only text their own phone.
- **Limits.** 3 texts per phone per 10 minutes, 25 texts per day per deployment (`DAILY_SEND_LIMIT` changes it), 160 characters each. PONG replies count toward the daily limit too, with at most 3 per phone per 10 minutes, and each IP address can start 20 new sessions per 10 minutes. They're in `lib/limits.ts`.
- **STOP is honoured.** Telnyx handles STOP, START and HELP on your messaging profile and sends the confirmation. The app never replies to them, and it won't text a phone that opted out.
- **Message text stays private.** Anyone with the link sees that a text arrived, with the number masked to its last 4 digits. Only the browser linked to a phone sees that phone's messages.

To text any US number from the page, set `SEND_FORM_PASSWORD` on the project and redeploy. A **Send to any US number** section appears that asks for it. Use a long random password (for example `openssl rand -base64 24`): anyone who knows it can text any US number from your balance. These sends count toward the daily limit, and each IP address gets 10 password attempts per 10 minutes.

## Calls

Only when `TELNYX_CONNECTION_ID` is set: the Call Control app that places your number's calls, and answers them when calls go to your app. Without it (and without `TELNYX_CALLS_GO_TO`), the page, the routes and the feed are exactly the SMS-only ones, and `/api/telnyx/voice` answers 200 and does nothing. Calls use the same Vercel OIDC token as texts (see [How sending is protected](#how-sending-is-protected)): no API key, and no new secret.

### Calls: three ways

You pick who answers calls to your number in the Telnyx dashboard you open from Vercel (Integrations → Telnyx → Open in Telnyx): open the number, then **Calls go to**. The integration sets `TELNYX_CALLS_GO_TO`, and the page says which one is on after you redeploy.

| Calls go to | Who runs the call | `TELNYX_CALLS_GO_TO` | About |
| --- | --- | --- | --- |
| **Your Vercel app** | Your code. Telnyx sends every call event to `app/api/telnyx/voice/route.ts`, and your code decides what happens: speak, gather with AI, record, transfer. | `app` (or unset) | about $0.005/min received, $0.007/min placed |
| **Telnyx AI assistant** | Telnyx, no code. The assistant answers, talks and hangs up; your app isn't involved. You change its greeting and instructions in the Telnyx dashboard. Calls end after 10 minutes (5 while browser calls are on). | `assistant` | about $0.06/min, billed per started minute |
| **Your phone** | Telnyx forwards the call to your mobile (US or Canada). Test from another phone: Calls from that phone itself hear busy (no loops). | `forward` | about $0.012/min while connected |
| **Nobody** | Callers hear busy. | `nobody` | Free |

Whichever you pick, **Call me back** still works: your app places the call with `TELNYX_CONNECTION_ID`, and its events come to `/api/telnyx/voice`, which runs the AI conversation below. When calls don't go to your app, the call names that route as its webhook (`TELNYX_VOICE_WEBHOOK_URL`, else your production domain). Incoming calls reach `/api/telnyx/voice` only when calls go to your app, so the route answers every one it gets without checking `TELNYX_CALLS_GO_TO`: after you switch back to **Your Vercel app**, calls work at once, and only the page waits for a redeploy.

### Talk to your assistant in the browser

When calls go to your AI assistant and `TELNYX_ASSISTANT_WEB_CALLS` is `on`, the page shows **Talk to it in your browser**. It asks for the microphone and calls `TELNYX_ASSISTANT_ID` over WebRTC with the [Telnyx WebRTC SDK](https://developers.telnyx.com/docs/development/webrtc/js-sdk/how-to/authenticating-your-app)'s anonymous login: no key and no token. `app/browser-call.tsx` loads the SDK only when someone selects the button.

- **It's billed to you.** Anyone with the page open can start a call to your assistant, at about $0.06 a minute (each call billed for at least a minute). Telnyx doesn't limit which websites can start one. That's why it's off by default: you turn web calls on for the assistant in the Telnyx dashboard.
- **5 minutes.** The page hangs up after 5 minutes, and while browser calls are on the assistant ends every call after 5 minutes too.
- **Only your assistant.** Browser calls can't dial phone numbers or 911.
- Telnyx can refuse a new browser call for a minute right after one ends. The page tries once more after 30 seconds, then says "Try again in a minute".

### Call your number (calls go to your app)

`app/api/telnyx/voice/route.ts` handles the call. Each step is one signed webhook and one awaited Telnyx command:

1. `call.initiated`: the route answers the call.
2. `call.answered`: it starts `gather_using_ai`. Telnyx's own AI says "Hi, this is your Vercel app. What can I help with?", talks with the caller and collects the fields in `GATHER_PARAMETERS` in `lib/voice.ts` (a name and a reason). Telnyx runs the conversation; your function only handles short webhooks.
3. `call.ai_gather.ended`: it speaks a one-line summary.
4. `call.speak.ended`: it hangs up.

The page shows the call as it happens: ringing, talking, wrapping up, ended. Anyone with the link sees that a call happened, with the number masked to its last 4 digits. The transcript and what the AI gathered only show in the browser linked to the caller's phone. To link it, key in the 4-digit code the page shows (or say it) during the call, or text the page's `PING` code. Nothing is recorded.

Each keyed digit is its own webhook, about half a second apart, and Runtime Cache reads across function instances can miss the previous digit. The route keeps digits in memory as well as in the cache and orders them by `occurred_at`, which covers most fast keying, but a digit handled by another instance can still be missed. The fallback is the transcript: Telnyx's AI hears the keyed or spoken digits as one turn ("9063"), and a user turn that is just the code (or "my code is …") links the phone too. The code isn't one of the fields the AI collects: its instructions (`GATHER_INSTRUCTIONS`, sent as `assistant.instructions`) tell it to say "Thanks, you're linked to the page." and carry on, so a caller who keys the code first still gets the conversation. A call gets 5 different wrong codes before it stops trying. For exact digit capture, store digits somewhere with atomic list operations, such as Redis.

The route verifies the signature like the inbound route, skips events it has already seen by `data.id`, and passes the event id as `command_id`, so Telnyx ignores a repeated command. It awaits every command before it returns, because Vercel stops the function once the response is sent. Where the call is in the flow travels with the call in `client_state`.

To change what the AI asks, edit `GREETING`, `GATHER_PARAMETERS` and `GATHER_INSTRUCTIONS` in `lib/voice.ts`. To use your own [Telnyx AI Assistant](https://developers.telnyx.com/docs/inference/ai-assistants/no-code-voice-assistant) instead, call `t.calls.actions.startAIAssistant(...)` on `call.answered`.

### Call me back

`app/api/call/route.ts` places a call with `POST /v2/calls` from `TELNYX_CONNECTION_ID`. When it's answered, the same AI conversation runs. Like sending, it's safe on a public URL:

- **It only calls a phone that called or texted first.** The number comes from the browser's session (the phone that keyed in, said or texted this page's code), never from the request.
- **Never 911, 933 or other N11 numbers** (211 to 911). The route refuses them, and any number with an N11 area code or exchange.
- **US and Canada only.** It refuses +1 numbers in the Caribbean and other non-US, non-Canadian areas, which are billed as international calls.
- **Limits.** 3 calls per phone per 10 minutes, 10 calls per day per deployment (`DAILY_CALL_LIMIT` changes it), counted separately from texts. Each call ends after 5 minutes. A phone that calls your number more than 3 times in 10 minutes gets a busy signal before the call is answered, so it costs nothing. They're in `lib/limits.ts`.

To call any US or Canadian number from the page, set `CALL_FORM_PASSWORD` and redeploy. A **Call any US or Canadian number** section appears that asks for it. It's separate from `SEND_FORM_PASSWORD`. Each IP address gets 10 password attempts per 10 minutes.

Placing a call from your own code:

```ts
import { callControl, dial } from "@/lib/telnyx";
import { encodeState } from "@/lib/voice";

// Its events go to /api/telnyx/voice, which runs the AI flow on call.answered.
const call = await dial("+14155550123", {
  clientState: encodeState({ dir: "out", step: "answering" }),
  timeLimitSecs: 300,
});

// Any other Call Control command, with the same short-lived token:
await callControl((t) =>
  t.calls.actions.speak(call.call_control_id, { payload: "Your code is 1 2 3 4.", voice: "AWS.Polly.Joanna-Neural" }),
);
```

### Things to know

- **911:** like every Telnyx number, this number can call emergency services, and that can't be turned off. It has no registered emergency (E911) address, so emergency services won't get your location: don't rely on it for emergencies. Under Telnyx policy each 911 call from a number without an address incurs a fee ($100 in the US). Never dial 911 to test. This demo never dials 911, 933 or other N11 numbers. See Telnyx's [emergency calling policy](https://support.telnyx.com/en/articles/8712528-dialing-emergency-services).
- **Consent.** US law (the TCPA) needs a person's prior consent for calls with an artificial or prerecorded voice, and an AI voice counts. Only call people who asked you to, like the phone that asked for **Call me back**. If you add recording (`record_start`), some US states need every party's consent: tell callers first.
- **Long calls and streaming.** Telnyx runs the AI conversation, so your functions only answer short webhooks (`maxDuration` is 30 seconds). If you stream call audio to your own WebSocket instead, Vercel closes it at the function's maximum duration (300 seconds on Hobby, 800 on Pro), and the call's audio stops. Use the Telnyx AI or keep streaming for short calls.
- **The token reaches the whole account.** Like texts, the short-lived token can list and control any call on your Telnyx account, but not numbers, billing or account settings.

## Where messages are kept

In [Vercel Runtime Cache](https://vercel.com/docs/runtime-cache), with no setup. Messages, delivery statuses and sessions expire after 24 hours, and the cache can drop them sooner. Each environment has its own cache, so a preview deployment doesn't see texts sent to production. On the Hobby plan, the cache and its monthly read and write allowance are shared by every project in your team. One open tab makes about 600 reads in 15 minutes, then stops polling until you select **Resume**.

### Keep messages for real

Everything that touches the cache is in `lib/store.ts`. Swap it for a database, or for Redis from the Vercel Marketplace, to keep messages for good. Redis's atomic list and counter commands also remove the small chance that two messages arriving at the same moment drop one from the feed.

## Environment variables

| Variable | Set by | Used for |
| --- | --- | --- |
| `TELNYX_SERVICE_ACCOUNT_ID` | The integration, as soon as you add the number | Your number's Telnyx service account. The app puts it in the audience of its Vercel OIDC token and sends straight to Telnyx. It isn't a secret. |
| `TELNYX_TOKEN_URL` | The integration, as soon as you add the number | Where the app exchanges its Vercel OIDC token for a short-lived Telnyx token: the fallback. It isn't a secret. |
| `TELNYX_PHONE_NUMBER` | The integration, after the identity check | The number you send from, in E.164 format |
| `TELNYX_MESSAGING_PROFILE_ID` | The integration, after the identity check | Optional. You don't need it to send: Telnyx picks the profile from the `from` number. |
| `TELNYX_MESSAGING_WEBHOOK_URL` | The integration, after the identity check, once the number is connected to a project with Production or you set an inbound webhook URL on it | Where this number's incoming texts and delivery receipts go. When you connect a project with Production, it's that project's `/api/telnyx/inbound` route. If more than one production project uses the number, texts go to one of them, and you choose which in Telnyx. |
| `TELNYX_PUBLIC_KEY` | The integration, after the identity check (it can take up to an hour after the number arrives) | The Ed25519 key that verifies webhook signatures |
| `TELNYX_DASHBOARD_URL` | The integration | Opens your Telnyx dashboard through Vercel sign-in, for the **Open Telnyx** and **Register for US texting** buttons. Without it, they open the Telnyx integration page in Vercel. |
| `TELNYX_CONNECTION_ID` | The integration, when the number has calling | The number's Call Control app: it answers your calls and places **Call me back** calls (`connection_id` in `POST /v2/calls`). Without it, the page and routes are SMS only. It isn't a secret. |
| `TELNYX_VOICE_WEBHOOK_URL` | The integration, when the number has calling | Where call events go: the `/api/telnyx/voice` route of the connected production project. Empty when calls don't go to your app. For information, like `TELNYX_MESSAGING_WEBHOOK_URL`. |
| `TELNYX_CALLS_GO_TO` | The integration, when the number has calling | Who answers calls: `app`, `assistant`, `forward` or `nobody`. Unset means `app` when `TELNYX_CONNECTION_ID` is set. **Call me back** works in every mode. |
| `TELNYX_ASSISTANT_ID` | The integration, when calls go to your AI assistant | The assistant that answers. It isn't a secret: the browser call uses it. |
| `TELNYX_ASSISTANT_WEB_CALLS` | The integration | `on` shows **Talk to it in your browser** (calls go to your assistant only). Off by default: anyone with the page can start a call billed to you. |
| `SEND_FORM_PASSWORD` | You, optional | Turns on **Send to any US number** on the home page |
| `DAILY_SEND_LIMIT` | You, optional | Texts per day the app may send: page sends, password sends and PONG replies together. Defaults to 25. |
| `CALL_FORM_PASSWORD` | You, optional | Turns on **Call any US or Canadian number** on the home page |
| `DAILY_CALL_LIMIT` | You, optional | Calls per day the app may place: **Call me back** and password calls together. Defaults to 10. |

Before the identity check passes, only `TELNYX_SERVICE_ACCOUNT_ID`, `TELNYX_TOKEN_URL` and `TELNYX_DASHBOARD_URL` are set. Variables added or changed after a deployment take effect on the next deployment.

Numbers added before the switch to OIDC may still have a `TELNYX_API_KEY` variable. While it's set, the app uses it instead of `TELNYX_TOKEN_URL` (and after the direct token, when `TELNYX_SERVICE_ACCOUNT_ID` is set). Vercel removes it once the number is moved to OIDC.

## Routes

- `app/api/telnyx/inbound/route.ts` receives Telnyx events. It verifies the Ed25519 signature over `${telnyx-timestamp}|${body}` with a five-minute tolerance, and answers 401 when the key, headers or signature are wrong. It skips events it has already seen by `data.id`, because retries and the failover URL can deliver an event twice. It replies PONG to PING and waits for that reply to send before it returns, so Vercel doesn't stop the function early. Everything else (the feed, pairing, delivery statuses) runs after the response, so it answers well within Telnyx's 2 seconds.
- `app/api/send/route.ts` takes `POST { text }` and texts the phone linked to this browser, or `POST { to, text, password }` when `SEND_FORM_PASSWORD` is set. It sends with the `telnyx` SDK (`client.messages.send`) and returns Telnyx's error detail when a send fails.
- `app/api/session/route.ts` gives this browser its pairing code, its Messages link and its QR code.
- `app/api/feed/route.ts` returns the live feed for the home page, calls included. When a delivery receipt is late, it asks Telnyx for the status once.
- `app/api/telnyx/voice/route.ts` receives call events and runs the AI call flow. When calls don't go to your app, it only handles **Call me back** calls. See [Calls](#calls).
- `app/api/call/route.ts` takes `POST {}` and calls the phone linked to this browser, or `POST { to, password }` when `CALL_FORM_PASSWORD` is set.

## Troubleshooting

- **The home page says "Add Telnyx to this project".** The project has none of `TELNYX_SERVICE_ACCOUNT_ID`, `TELNYX_TOKEN_URL` or `TELNYX_API_KEY`. Connect the Telnyx phone number to the project in Vercel, then redeploy.
- **The home page says "Verify your identity to get your number".** The identity check hasn't passed yet. Redeploy once the number is assigned.
- **The page doesn't update when you text.** Check that you're on the production domain: preview deployments don't receive texts. Redeploy if the deployment is older than connecting the number. On Pro with several function regions, the webhook and the page can land in different regions. On Hobby, the Runtime Cache pauses when the team's monthly allowance runs out. Your function logs for `/api/telnyx/inbound` show every text either way.
- **Texts to this number go to a different project.** Each number sends its texts to one place. Open the number in Telnyx (from the integration in Vercel) to see where they go, and pick another connected project or enter a URL there.
- **Sending fails with "Telnyx token 403".** This project isn't connected to the number in the environment it's running in (Production, Preview or Development). Connect it in Vercel under the number's **Projects**, then redeploy. The send route answers 403.
- **Sending fails with "Telnyx token 401".** The Vercel OIDC token is missing or expired. On Vercel, redeploy; locally, run `vercel env pull .env.local` again.
- **Sending fails with "TELNYX_TOKEN_URL isn't set".** The deployment is older than connecting the number. Redeploy.
- **Sending fails with "No Vercel OIDC token is available" locally.** Run `vercel env pull .env.local` again: the local OIDC token lasts 12 hours.
- **Sending fails with "Telnyx 401".** Telnyx refused the token. The app retries once by itself: with the direct token it falls back to `TELNYX_TOKEN_URL`, and with an exchanged token it gets a new one. If the fallback fails too, you see its error instead (usually "Telnyx token 403"). If it keeps failing, check that the number is still connected to this project in Vercel. The send route answers 401.
- **The inbound route answers 401.** Either `TELNYX_PUBLIC_KEY` is missing from this deployment, or the request didn't come from Telnyx. Redeploy after you connect the number.
- **A text to a US mobile phone is "held by the carrier".** This is expected until your campaign is approved. Select **Register for US texting**, or open Telnyx and go to **US registration**.
- **Your phone isn't a US number.** You can text the page from any country, but it can only text US numbers back.
- **The page has no call section.** `TELNYX_CONNECTION_ID` isn't in this deployment. If your number has calling, redeploy.
- **Calls fail with "Telnyx 403", or the logs for `/api/telnyx/voice` say "call command refused (403)".** Calling isn't enabled for your number's token yet. Telnyx turns it on for the number; once it's on, calls work without a redeploy. If it persists, contact support.
- **A call rings out, or goes quiet after the greeting.** Check the function logs for `/api/telnyx/voice`: every event and every failed command is logged there. Make sure the production domain is public (no Deployment Protection) and that you redeployed after Vercel added `TELNYX_CONNECTION_ID`.
- **"Call me back" says "Call or text your number with this page's code first".** This browser isn't linked to a phone yet. Call your number and key in the 4-digit code, or text the `PING` code. When calls don't go to your app, only texting the code links a phone.
- **The page says the wrong thing about who answers calls.** It reads `TELNYX_CALLS_GO_TO` when it's built. Redeploy after you change **Calls go to**.
- **"Talk to it in your browser" says "Try again in a minute".** Telnyx refused the browser login. Right after a call this clears within a few minutes. If it never works, check that web calls are on for the assistant in the Telnyx dashboard.

## Local development

```sh
vercel link && vercel env pull .env.local   # also writes VERCEL_OIDC_TOKEN (valid 12 hours)
npm install
npm run dev
npm test
```

Incoming webhooks need a public URL to reach your computer, such as a tunnel from `ngrok http 3000`. Set that URL as the inbound webhook on the phone number in Vercel while you test, and change it back when you're done.

## Support

Open **Telnyx** from the integration page in Vercel and go to **Support**. Select **Copy support details** and paste them into an email to [support@telnyx.com](mailto:support@telnyx.com).
