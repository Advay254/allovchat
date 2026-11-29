# Links, counts and signed-in devices

## Links that close by themselves

`POST /api/links/{id}/lifetime` takes any of these (each is optional, and each sets an exact state):

| Field | Meaning |
|---|---|
| `expires_in_hours` | The link stops taking new chats this many hours from now. Allowed: 1, 6, 24, 72, 168, 720. `0` means never |
| `one_time` | The link closes after the next chat starts |
| `reset_used` | Opens a used one-time link for one more chat |

A link that has expired, been used, or been paused shows guests the same "This link isn't active" page, so nobody learns which. Chats that already started are never affected. They keep their own end time (at most 7 days). Two guests arriving together on a one-time link can't both get in. A guest who repeats the request that already worked (a lost response, a double tap) is simply let back into their chat, even after the link has closed.

Pausing and resuming a link works as before (`POST /api/links/{id}/active`). Resuming a used one-time link does not reopen it, use `reset_used` for that. The welcome message per link is part of the existing link settings.

## Counts for Home and Links

`GET /api/links/summary` returns every link with its numbers, and the totals:

- per link: `chats`, `pending` (requests waiting for approval), `unread` (guest messages you haven't opened), `last_at`, `active`, `expired`, `used`, `open` (a guest could start a chat right now), `expires_at`, `one_time`, `encrypted`, `url`
- `totals`: `links`, `open_links`, `chats`, `pending`, `unread`

`GET /api/links/{id}/meta` returns the same fields for one link. The `url` is what a QR code should contain. The app draws the QR image itself. The older `GET /api/links/{id}/qr.png` still works.

## Signed-in devices

| Endpoint | Purpose |
|---|---|
| `GET /api/sessions` | Where the account is signed in: `id` (short, only good for signing a device out), `kind` (`owner` for a browser, `app`), `label`, `created_at`, `last_used`, `expires_at`, `current`. This device comes first |
| `POST /api/sessions/revoke` | Sign one other device out: `{"id": "..."}` |
| `POST /api/sessions/revoke-others` | Sign out every device except this one. Returns `signed_out`. Repeating it changes nothing |
| `POST /api/sessions/label` | Name this device, for example `{"label": "Pixel 7"}` (up to 40 characters) |

`last_used` is updated at most once every five minutes. Changing your password signs other devices out too, and so does recovery.
