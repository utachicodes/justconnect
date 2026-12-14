# Agent through WhatsApp

Goal: control your coding agent from WhatsApp on the same phone, with no
app to install. The WhatsApp side is a viewer channel on the relay
(`services/relay`): pairing, rooms, snapshots, replay, and the bridge
protocol are unchanged. Pure helpers live in
`services/relay/src/whatsapp.ts`; the webhook wiring lives in
`services/relay/src/relay.ts` behind the `WHATSAPP_*` env config.

## Why the relay, not the bridge

The bridge runs on your machine, usually behind NAT, so Meta cannot
deliver webhooks to it. The relay is already the public endpoint both
sides trust. WhatsApp therefore joins as a third kind of viewer, next
to the web app: the relay pairs a phone number to a room, translates
texts into protocol commands, and translates a throttled subset of
events back into texts.

## Pairing

1. Start the bridge. It shows a 6-digit pairing code (it already does).
2. Text the relay's WhatsApp number: `pair 123456`.
3. The relay pairs that phone number to the room, like a web viewer,
   and replies with the agent name. The binding is `phone -> viewer
   token` plus a synthetic viewer socket in the room, in memory for
   now (rooms are in-memory today; both move together when the relay
   grows Redis storage).

Unpaired numbers get pairing instructions, never command execution.
Codes keep the existing TTL and expiry rules. Brute-force protection
beyond that (per-number attempt limits) is a follow-up: the code is
6 digits and expires in 15 minutes by default.

## Commands (inbound)

Any text that is not a command is sent to the agent verbatim as a
`message.send` (no `sessionID`: the bridge targets the selected
session or creates one, exactly as the web client's queue does).

- `pair 123456` (or `/pair 123456`): pair this number.
- `/sessions`: `session.list`, rendered as a text list.
- `/new [title]`: `session.create`; the reply confirms.
- `/stop`: `message.abort` for the selected session.
- `/approve` / `/always` / `/deny`: answer the latest permission
  request (`once` / `always` / `reject`, the web client's values).
- `/help`: the command list.

Questions from the agent (`question.ask`) are notified, not answered,
in v1: answering structured questions over chat needs its own design.

## Replies (outbound)

The translator is per phone and deliberately stingy, because every
WhatsApp text costs money and attention:

- Assistant replies are sent once, when the session's turn goes idle,
  using the latest `message.upsert` text for that session. Streaming
  deltas never become messages.
- Permission requests are sent immediately, with their patterns.
- Command results (`/sessions`, errors) are sent to the issuing phone
  only, correlated by command id like web viewers.
- Agent errors and bridge-offline transitions are sent as short texts.
- Everything is chunked under WhatsApp's 4096-character limit.

Deltas, tool parts, reasoning, and typing indicators are not forwarded
in v1. If a turn is still running, the phone stays quiet until it ends
or a permission request arrives.

## Webhook (Meta Cloud API)

- `GET /whatsapp/webhook`: `hub.mode`/`hub.verify_token`/`hub.challenge`
  verification for subscribing the webhook.
- `POST /whatsapp/webhook`: verify `X-Hub-Signature-256` against the
  raw body with the app secret, answer 200 immediately, then process.
  Message ids are deduped in memory (Meta retries deliveries).
- Outbound sends use the Cloud API
  (`POST /{whatsapp-phone-number-id}/messages`) with a bearer token.

Configuration is environment-only, all optional; without it the routes
are not registered:

- `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET` (inbound proof)
- `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` (outbound sends)
- `WHATSAPP_GRAPH_VERSION` (default `v21.0`)

## Limits and follow-ups

- In-memory bindings and dedupe lose state on relay restart; pairing
  again fixes both.
- No media in v1: inbound non-text and outbound attachments are
  skipped. Voice notes are a separate ASR problem (see `TODO.md`).
- No group chats, no broadcast lists: one phone number, one viewer.
- The 24-hour customer-care window applies to outbound texts after
  the user messages first; long idle turns may need template messages,
  which are out of scope until the basic loop proves useful.

## Status

- [x] Pure helpers (`services/relay/src/whatsapp.ts`) with tests:
  webhook verification, signature check, inbound parsing, command
  parsing, chunking, event translation.
- [x] Relay wiring: routes, synthetic viewer sockets, command routing,
  outbound sender, env config in `services/relay/src/index.ts`.
- [x] Integration test: fake bridge over WebSocket plus signed webhook
  POSTs end to end (`services/relay/src/whatsapp-relay.test.ts`).
