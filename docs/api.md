# Developer API

Build bots, dashboards and integrations on top of allovchat. The machine-readable description is served at `/api/v1/openapi.json`.

Use it from a server. Never put a key in a web page or an app: the API does not allow browser (cross-origin) requests, on purpose.

## Keys and scopes

Make a key while signed in with `POST /api/keys` (`name`, `scopes`, optional `expires_in_days`). The app gets a Developer screen for this later. The key looks like `alv_` followed by 48 characters. It is shown once, and the server stores only a hash of it, so a lost key can't be recovered, only replaced. Send it as `Authorization: Bearer alv_...`.

A key belongs to your account and does only what its scopes allow:

| Scope | Lets the key |
|---|---|
| `links:read` | List and read links and their counts |
| `links:write` | Create, pause and delete links |
| `chats:read` | Read chat metadata. Never message text |
| `chats:write` | Accept, block and end chats |
| `messages:read` | Read messages (ciphertext in encrypted chats) and mark them read |
| `messages:send` | Send messages (ciphertext in encrypted chats) |
| `webhooks:manage` | Create and delete webhooks |

Keys can expire (up to 365 days) and can be revoked at any time. You can have 10 active keys. A key is limited to 600 requests a minute, and answers `429` with `Retry-After` beyond that. A key can't make other keys. Disabling your account stops all its keys.

## Rules for every request

- `POST` bodies are JSON with `Content-Type: application/json`.
- Errors always look like `{"error": "message"}` with the matching status: `400` bad input, `401` missing or invalid key, `403` missing scope, `404` not found (also for things that belong to someone else), `429` slow down.
- Anything that creates something takes a retry key (`idempotency_key` for links, `cid` for messages), so a retry never makes a second one.

## Endpoints

| Method and path | Scope | Purpose |
|---|---|---|
| `GET /api/v1/account` | any | Username, and counts of links, chats, pending and unread |
| `GET /api/v1/links` | `links:read` | Links with counts, state and address |
| `POST /api/v1/links` | `links:write` | Create a link: `label`, optional `pub`, optional `idempotency_key` |
| `GET /api/v1/links/{id}` | `links:read` | One link |
| `POST /api/v1/links/{id}/pause` | `links:write` | `{"paused": true}` or `false` |
| `POST /api/v1/links/{id}/delete` | `links:write` | Delete the link and its chats |
| `GET /api/v1/chats` | `chats:read` | Chat metadata. Filters: `link_id`, `status`, `limit` |
| `GET /api/v1/chats/{id}` | `chats:read` | One chat |
| `POST /api/v1/chats/{id}/accept` | `chats:write` | Accept a pending chat |
| `POST /api/v1/chats/{id}/block` | `chats:write` | Block the guest |
| `POST /api/v1/chats/{id}/end` | `chats:write` | End the chat for both people now |
| `GET /api/v1/chats/{id}/messages` | `messages:read` | Messages after `after`, oldest first. Reading never marks anything read |
| `POST /api/v1/chats/{id}/messages` | `messages:send` | `body`, optional `cid`, optional `reply` |
| `POST /api/v1/chats/{id}/read` | `messages:read` | Mark the guest's messages read |
| `GET`, `POST /api/v1/webhooks` | `webhooks:manage` | List and create webhooks |
| `POST /api/v1/webhooks/{id}/delete` | `webhooks:manage` | Delete one |
| `POST /api/v1/webhooks/{id}/test` | `webhooks:manage` | Send a `ping` and switch the address back on |
| `GET /api/v1/webhooks/{id}/deliveries` | `webhooks:manage` | The last 50 deliveries |

A chat has to be accepted before anyone can send in it. Chat metadata never includes names or text. In an encrypted chat it includes `guest_pub` and `link_pub`, the public keys a bot needs.

## Encrypted chats and bots

The server can't read an encrypted chat, so the API can't either. Message bodies in and out are ciphertext (`e1.<iv>.<data>`). A bot that needs to read or write messages holds its own key pair and plays the owner of its own link:

1. Make a P-256 key pair. Create a link with `pub` set to the public half. Guests who open that link encrypt to it.
2. For each chat, take `guest_pub` from the chat. Combine your private key with it (ECDH), derive an AES-256-GCM key with HKDF, and open or seal messages with it. The exact scheme, including the additional data that binds a message to its sender, is in `examples/bot.mjs`.
3. Keep the private key safe. Nobody, including the server, can recover it for you.

`examples/bot.mjs` is a complete working echo bot in about a hundred lines. It was run against a real server with a guest using the real browser code.

Chats that are not end-to-end encrypted carry plain text, which the server can read, and the API returns and accepts it as is.

## Webhooks

A webhook tells your server when something happens, so you don't have to poll. Create one with a public `https` address and a list of events:

| Event | When | `data` |
|---|---|---|
| `chat.created` | A guest starts a chat on one of your links | `chat_id`, `link_id`, `status`, `e2e` |
| `chat.updated` | A chat is accepted or blocked | `chat_id`, `link_id`, `status` |
| `chat.ended` | A chat is left, deleted or expires | `chat_id`, `link_id` |
| `message.created` | A message is sent in one of your chats, by either side | `chat_id`, `message_id`, `side`, `has_attachment`, `e2e` |
| `ping` | You asked for a test | none |

Webhooks carry metadata only, never message text, names or attachments. Fetch the messages from the API if you need them.

Each delivery is a `POST` with this JSON body: `{"id": "evt_12", "type": "...", "created_at": "...", "data": {...}}`. Headers: `X-Allov-Event`, `X-Allov-Delivery` (the same on every retry of one delivery, so you can drop repeats) and `X-Allov-Signature`.

### Verifying the signature

The signature header is `t=<unix time>,v1=<hex>`. The value is HMAC-SHA256, keyed with your webhook secret (`whsec_...`, shown once when you create the webhook), over the text `<t>.<raw request body>`. Compute it on the raw bytes you received, compare in constant time, and reject anything whose time is more than five minutes old.

```js
import { createHmac, timingSafeEqual } from 'node:crypto';
function verify(secret, header, rawBody) {
  const t = /t=(\d+)/.exec(header)?.[1], v1 = /v1=([0-9a-f]+)/.exec(header)?.[1];
  if (!t || !v1 || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const want = createHmac('sha256', secret).update(t + '.').update(rawBody).digest();
  const got = Buffer.from(v1, 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}
```

### Delivery

Answer with any `2xx` within 8 seconds. Anything else, or no answer, is retried after 30 seconds, 2 minutes, 10 minutes, 1 hour, 3 hours, 6 hours and 12 hours, then given up on. Events for one address are sent in the order they happened, but a retry can arrive after a later event, so use `created_at` and the ids. An address whose deliveries keep failing (30 in a row) is switched off. Sending a `test` switches it back on. Events are kept for three days.

Webhook addresses must be public `https` URLs. The server refuses addresses that point at private, local or internal networks, checks again when it connects, and never follows redirects. The signing secret is stored on the server because the server needs it to sign, so keep your database access as private as you would for any secret.
