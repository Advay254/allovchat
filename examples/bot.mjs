// A small chat bot built on the allovchat developer API. It echoes what guests write.
//
// It shows the one thing that matters for encrypted chats: the server can't read messages, so the bot keeps its own
// key pair, publishes the public half on its link, and encrypts and decrypts messages itself.
//
//   ALLOV_URL=https://your-server ALLOV_KEY=alv_... node examples/bot.mjs
//
// The key needs these scopes: links:read, links:write, chats:read, chats:write, messages:read, messages:send.
// Node 20 or newer. The bot's private key and its progress are kept in bot-state.json, so keep that file private.
import { readFile, writeFile } from 'node:fs/promises';

const BASE = (process.env.ALLOV_URL || '').replace(/\/$/, ''), KEY = process.env.ALLOV_KEY || '';
if (!BASE || !KEY) { console.error('Set ALLOV_URL and ALLOV_KEY'); process.exit(2); }
const STATE_FILE = process.env.BOT_STATE || 'bot-state.json';
const { subtle } = globalThis.crypto;
const te = new TextEncoder(), td = new TextDecoder();
const b64 = (buf) => Buffer.from(buf).toString('base64url');
const unb64 = (s) => new Uint8Array(Buffer.from(s, 'base64url'));
const randHex = (n) => Buffer.from(crypto.getRandomValues(new Uint8Array(n))).toString('hex');

// ---- the same end-to-end scheme the app uses: ECDH P-256, HKDF, AES-256-GCM ----
const CURVE = { name: 'ECDH', namedCurve: 'P-256' };
async function newPair() {
  const p = await subtle.generateKey(CURVE, true, ['deriveBits']);
  return { pub: b64(await subtle.exportKey('raw', p.publicKey)), priv: await subtle.exportKey('jwk', p.privateKey) };
}
async function sharedKey(privJwk, peerPub) {
  const priv = await subtle.importKey('jwk', privJwk, CURVE, false, ['deriveBits']);
  const pub = await subtle.importKey('raw', unb64(peerPub), CURVE, false, []);
  const bits = await subtle.deriveBits({ name: 'ECDH', public: pub }, priv, 256);
  const hk = await subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: te.encode('allovchat-e2e-v1'), info: te.encode('chat') }, hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
const aad = (side) => te.encode('v1:m:' + side); // binds a message to the side that sent it
async function seal(key, text, side) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return 'e1.' + b64(iv) + '.' + b64(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(side) }, key, te.encode(text)));
}
async function open(key, body, side) {
  const p = body.split('.');
  return td.decode(await subtle.decrypt({ name: 'AES-GCM', iv: unb64(p[1]), additionalData: aad(side) }, key, unb64(p[2])));
}

// ---- the API ----
async function api(method, path, body) {
  const res = await fetch(BASE + path, { method, headers: { Authorization: 'Bearer ' + KEY, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${json.error || ''}`);
  return json;
}

let state = {};
try { state = JSON.parse(await readFile(STATE_FILE, 'utf8')); } catch { /* first run */ }
const save = () => writeFile(STATE_FILE, JSON.stringify(state), { mode: 0o600 });

if (!state.priv) { // first run: make the bot's keys and its link
  const pair = await newPair();
  const link = await api('POST', '/api/v1/links', { label: 'Echo bot', pub: pair.pub, idempotency_key: randHex(16) });
  state = { priv: pair.priv, pub: pair.pub, link: link.id, cursors: {} };
  await save();
  console.log('Your bot is live at', link.url);
}

async function handleChat(chat) {
  if (chat.status === 'pending') await api('POST', `/api/v1/chats/${chat.id}/accept`, {});
  if (chat.status === 'blocked' || !chat.e2e || !chat.guest_pub) return;
  const key = await sharedKey(state.priv, chat.guest_pub);
  const after = state.cursors[chat.id] || 0;
  const { messages, next_after } = await api('GET', `/api/v1/chats/${chat.id}/messages?after=${after}`);
  for (const m of messages) {
    if (m.side !== 'v' || m.deleted) continue; // only what the guest wrote
    let text;
    try { text = await open(key, m.body, 'v'); } catch { continue; } // not ours to read
    console.log(`chat ${chat.id}: ${text}`);
    // a stable cid per incoming message means a restart can never answer it twice
    await api('POST', `/api/v1/chats/${chat.id}/messages`, { body: await seal(key, 'echo: ' + text, 'o'), cid: ('00000000000000000000000000000000' + chat.id.toString(16) + m.id.toString(16)).slice(-32) });
  }
  state.cursors[chat.id] = next_after;
  if (messages.length) await api('POST', `/api/v1/chats/${chat.id}/read`, {});
}

for (;;) {
  try {
    const { chats } = await api('GET', `/api/v1/chats?link_id=${state.link}`);
    for (const chat of chats) await handleChat(chat);
    await save();
  } catch (e) { console.error(e.message); }
  await new Promise((r) => setTimeout(r, 3000));
}
