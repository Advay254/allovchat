// Client side of the encrypted key vault (see docs/encryption.md for the protocol and its limits).
//
// This file holds logic only: no screens. It is shared by the web interface and the Android bundle.
// Every account has one master key (MK) made here. The server only ever receives MK sealed, once under a key stretched
// from the password and once under a key derived from the recovery code. Chat keys are sealed with MK before upload.
(function () {
  const enc = new TextEncoder(), dec = new TextDecoder();
  const V = 'allovchat-vault-v1';
  const ITER_DEFAULT = 600000, ITER_MIN = 200000, TARGET_MS = 900;
  const e2e = window.e2e;
  const subtle = window.crypto && crypto.subtle;
  const ok = !!(e2e && e2e.ok && subtle);

  // ---- how requests are made. The Android sign-in screen swaps this for one that knows the server address and token ----
  let transport = (path, body) => window.api(path, body);
  const call = (path, body) => transport(path, body);

  // ---- small helpers ----
  const rnd = (n) => crypto.getRandomValues(new Uint8Array(n));
  const aad = (...p) => enc.encode([V, ...p].join('|'));
  const aesKey = (raw, uses) => subtle.importKey('raw', raw, 'AES-GCM', false, uses);

  // Sealed format: k1.<iv>.<ciphertext>, AES-256-GCM, fresh 12 byte IV. The AAD ties a blob to its place.
  async function seal(key, bytes, ad) {
    const iv = rnd(12);
    const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: ad }, key, bytes);
    return 'k1.' + e2e.b64(iv) + '.' + e2e.b64(ct);
  }
  async function open(key, blob, ad) {
    const p = String(blob).split('.');
    if (p[0] !== 'k1' || p.length !== 3) throw new Error('bad format');
    return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: e2e.unb64(p[1]), additionalData: ad }, key, e2e.unb64(p[2])));
  }

  // ---- password: PBKDF2-SHA256 with a per-account salt and a stored iteration count ----
  async function pwKey(password, salt, iter) {
    const base = await subtle.importKey('raw', enc.encode(String(password).normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
    return subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  // The iteration count is measured on the device that makes the vault: the server's suggestion, lowered if this phone
  // would need more than about a second for it. Each vault stores its own count, so this never locks anyone out.
  async function pickIter(suggest) {
    const top = Math.max(ITER_MIN, suggest || ITER_DEFAULT);
    try {
      const salt = rnd(16), n = 50000;
      await pwKey('warm up', salt, 10000);
      const t0 = performance.now();
      await pwKey('measure', salt, n);
      const ms = Math.max(performance.now() - t0, 1);
      const fit = Math.floor((n / ms) * TARGET_MS / 10000) * 10000;
      return Math.min(top, Math.max(ITER_MIN, fit));
    } catch (e) { return top; }
  }

  // ---- recovery code: 160 random bits, shown as 8 groups of 4 (Crockford base32, no look-alike letters) ----
  const ALPHA = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  function codeText(bytes) {
    let bits = 0, acc = 0, out = '';
    for (const b of bytes) { acc = (acc << 8) | b; bits += 8; while (bits >= 5) { out += ALPHA[(acc >>> (bits - 5)) & 31]; bits -= 5; } acc &= (1 << bits) - 1; }
    return out.match(/.{4}/g).join('-');
  }
  // Accepts spaces, dashes, lower case, and the usual mix-ups (O for 0, I or L for 1). Returns the 20 bytes, or null.
  function codeBytes(text) {
    const s = String(text || '').toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
    if (s.length !== 32) return null;
    let bits = 0, acc = 0; const out = [];
    for (const c of s) { const v = ALPHA.indexOf(c); if (v < 0) return null; acc = (acc << 5) | v; bits += 5; if (bits >= 8) { out.push((acc >>> (bits - 8)) & 255); bits -= 8; } acc &= (1 << bits) - 1; }
    return new Uint8Array(out);
  }
  // Two values from the code with different labels: one seals MK, the other proves to the server that you hold the code.
  async function codeKeys(bytes) {
    const hk = await subtle.importKey('raw', bytes, 'HKDF', false, ['deriveKey', 'deriveBits']);
    const salt = enc.encode(V);
    const wrap = await subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('rc-wrap') }, hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const auth = e2e.b64(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('rc-auth') }, hk, 256));
    return { wrap, auth };
  }

  // ---- where this device keeps MK: a non-extractable key in IndexedDB, so page scripts can use it but not read it ----
  let memMK = null;
  const idb = (mode, fn) => new Promise((res, rej) => {
    let r; try { r = indexedDB.open('allov-vault', 1); } catch (e) { rej(e); return; }
    r.onupgradeneeded = () => r.result.createObjectStore('k');
    r.onerror = () => rej(r.error);
    r.onsuccess = () => {
      const d = r.result, t = d.transaction('k', mode), q = fn(t.objectStore('k'));
      t.oncomplete = () => { d.close(); res(q && q.result); }; t.onerror = t.onabort = () => { d.close(); rej(t.error); };
    };
  });
  async function localMK(id) {
    if (memMK && memMK.id === id) return memMK.key;
    try { const rec = await idb('readonly', (s) => s.get('mk')); if (rec && rec.id === id && rec.key) { memMK = rec; return rec.key; } } catch (e) {}
    return null;
  }
  async function keepMK(id, raw) {
    const key = await aesKey(raw, ['encrypt', 'decrypt']);
    memMK = { id, key };
    try { await idb('readwrite', (s) => s.put(memMK, 'mk')); } catch (e) {} // if storage is unavailable MK lives until the page closes
    return key;
  }

  // Names of local keys known to be in the vault, so signing out only removes keys that can be restored.
  const synced = () => new Set(e2e.K.get('synced') || []);
  const markSynced = (names) => { const s = synced(); names.forEach((n) => s.add(n)); e2e.K.set('synced', [...s]); };
  const keyName = (kind, ref, slug) => (kind === 'link' ? 'link:' + ref : 'g:' + slug);

  // ---- account facts ----
  async function info() { return call('/api/vault'); }

  // ---- create ----
  async function create(password, i) {
    const mkRaw = rnd(32), code = codeText(rnd(20)), cb = codeBytes(code), salt = rnd(16);
    const iter = await pickIter(i.recommended_iter);
    const [pk, ck, mk] = [await pwKey(password, salt, iter), await codeKeys(cb), await aesKey(mkRaw, ['encrypt', 'decrypt'])];
    const body = {
      iter, salt: e2e.b64(salt),
      wrapped_pw: await seal(pk, mkRaw, aad('mk-pw', i.id)),
      wrapped_rc: await seal(ck.wrap, mkRaw, aad('mk-rc', i.id)),
      rc_auth: ck.auth,
      rc_display: await seal(mk, enc.encode(code), aad('rc-display', i.id))
    };
    await call('/api/vault/create', body);
    await keepMK(i.id, mkRaw);
    e2e.K.set('rcpending', { id: i.id }); // until the person confirms they saved the code, it is shown again
    return code;
  }

  // ---- sign-in: unlock the vault, or make one ----
  // Returns { state: 'ready' | 'created' | 'mismatch', code? }.
  async function onLogin(password) {
    if (!ok) return { state: 'unsupported' };
    const i = await info();
    if (!i.exists) return { state: 'created', code: await create(password, i) };
    try {
      const raw = await open(await pwKey(password, e2e.unb64(i.kdf.salt), i.kdf.iter), i.wrapped_pw, aad('mk-pw', i.id));
      await keepMK(i.id, raw);
    } catch (e) { return { state: 'mismatch' }; }
    return { state: 'ready' };
  }

  // What this device can do right now, without asking for anything.
  //   none    signed in, but no vault yet (older account or older session)
  //   locked  a vault exists, but this device doesn't hold its key
  //   ready   unlocked
  async function state() {
    if (!ok) return 'unsupported';
    const i = await info();
    if (!i.exists) return 'none';
    return (await localMK(i.id)) ? 'ready' : 'locked';
  }

  // ---- chat keys ----
  const keyAad = (id, kind, ref) => aad('key', id, kind, ref);
  async function sealKey(kind, ref, ent) {
    const i = await info(), mk = await localMK(i.id);
    if (!mk) throw new Error('locked');
    return seal(mk, enc.encode(JSON.stringify(ent)), keyAad(i.id, kind, ref));
  }

  // Bring this device and the vault level: restore keys that are only in the vault, upload keys that are only here.
  // Only keys for links the account owns and chats saved to it are sent, because the server refuses anything else.
  async function syncKeys() {
    const i = await info();
    const mk = i.exists && await localMK(i.id);
    if (!mk) return { restored: 0, uploaded: 0, locked: true };
    const [st, kk, links, chats] = await Promise.all([call('/api/vault/status'), call('/api/vault/keys'), call('/api/links'), call('/api/chats')]);
    const slugOf = new Map(chats.filter((t) => t.role !== 'owner').map((t) => [t.id, t.slug]));
    let restored = 0, uploaded = 0; const names = [];
    for (const k of kk.keys || []) {
      const slug = k.kind === 'chat' ? slugOf.get(k.ref) : '';
      if (k.kind === 'chat' && !slug) continue; // the chat is no longer saved here
      const name = keyName(k.kind, k.ref, slug);
      names.push(name);
      if (e2e.K.get(name)) continue;
      try { e2e.K.set(name, JSON.parse(dec.decode(await open(mk, k.blob, keyAad(i.id, k.kind, k.ref))))); restored++; } catch (e) {}
    }
    const have = { link: new Set(st.links || []), chat: new Set(st.chats || []) }, out = [];
    for (const l of links) {
      const ent = e2e.K.get('link:' + l.id);
      if (ent && ent.priv && (!l.pubkey || ent.pub === l.pubkey) && !have.link.has(l.id)) out.push({ kind: 'link', ref: l.id, name: 'link:' + l.id, ent });
    }
    for (const t of chats) {
      if (t.role === 'owner') continue;
      const ent = e2e.K.get('g:' + t.slug);
      if (ent && ent.priv && !have.chat.has(t.id)) out.push({ kind: 'chat', ref: t.id, name: 'g:' + t.slug, ent });
    }
    for (let n = 0; n < out.length; n += 20) {
      const part = out.slice(n, n + 20), keys = [];
      for (const o of part) keys.push({ kind: o.kind, ref: o.ref, blob: await seal(mk, enc.encode(JSON.stringify(o.ent)), keyAad(i.id, o.kind, o.ref)) });
      try { await call('/api/vault/keys', { keys }); uploaded += part.length; names.push(...part.map((o) => o.name)); } catch (e) { /* tried again on the next sync */ }
    }
    markSynced(names);
    return { restored, uploaded, locked: false };
  }
  // Upload one key right after it is made (a new link). If it can't be sent now, the next sync does it.
  async function backup(kind, ref, ent, slug) {
    try {
      const i = await info();
      if (!i.exists || !(await localMK(i.id))) return false;
      await call('/api/vault/keys', { keys: [{ kind, ref, blob: await sealKey(kind, ref, ent) }] });
      markSynced([keyName(kind, ref, slug)]);
      return true;
    } catch (e) { return false; }
  }

  // present: the key is on this device. restorable: only in the vault. missing: nowhere this account can reach.
  async function keyState(kind, ref, hasLocal) {
    if (hasLocal) return 'present';
    try { const s = await call('/api/vault/status'); return (kind === 'link' ? s.links : s.chats || []).includes(ref) ? 'restorable' : 'missing'; }
    catch (e) { return 'missing'; }
  }

  // ---- password change: nothing is lost, only the password copy of MK is replaced ----
  async function unwrapWithPassword(password, i) {
    return open(await pwKey(password, e2e.unb64(i.kdf.salt), i.kdf.iter), i.wrapped_pw, aad('mk-pw', i.id));
  }
  async function changePassword(current, next) {
    const i = await info();
    if (!i.exists) throw new Error('Set up your key vault first');
    let raw;
    try { raw = await unwrapWithPassword(current, i); } catch (e) { const er = new Error("That isn't your current password"); er.status = 401; throw er; }
    const salt = rnd(16), iter = await pickIter(i.recommended_iter);
    const wrapped = await seal(await pwKey(next, salt, iter), raw, aad('mk-pw', i.id));
    await call('/api/vault/password', { current_password: current, new_password: next, version: i.version, iter, salt: e2e.b64(salt), wrapped_pw: wrapped });
    await keepMK(i.id, raw);
  }

  // ---- show the recovery code again (needs the password) ----
  async function revealCode(password) {
    const i = await info();
    if (!i.exists) throw new Error('No recovery code yet');
    let raw;
    try { raw = await unwrapWithPassword(password, i); } catch (e) { throw new Error("That isn't your password"); }
    return dec.decode(await open(await aesKey(raw, ['decrypt']), i.rc_display, aad('rc-display', i.id)));
  }
  // The code made at account creation, if the person hasn't confirmed saving it yet. Needs this device unlocked.
  async function pendingCode() {
    const p = e2e.K.get('rcpending');
    if (!p) return null;
    try {
      const i = await info(), mk = await localMK(i.id);
      if (!i.exists || i.id !== p.id || !mk) return null;
      return dec.decode(await open(mk, i.rc_display, aad('rc-display', i.id)));
    } catch (e) { return null; }
  }
  const confirmCode = () => e2e.K.del('rcpending');

  // ---- forgot the password: use the recovery code (works signed out) ----
  async function recover(username, codeInput, newPassword) {
    const cb = codeBytes(codeInput);
    if (!cb) { const er = new Error("That doesn't look like a recovery code. It has 32 letters and numbers."); er.status = 400; throw er; }
    const ck = await codeKeys(cb);
    const r = await call('/api/vault/recover/open', { username, rc_auth: ck.auth });
    let raw;
    try { raw = await open(ck.wrap, r.wrapped_rc, aad('mk-rc', r.id)); } catch (e) { throw new Error("That recovery code didn't work"); }
    const code = codeText(rnd(20)), nk = await codeKeys(codeBytes(code)), salt = rnd(16), iter = await pickIter(ITER_DEFAULT);
    await call('/api/vault/recover/finish', {
      username, rc_auth: ck.auth, new_password: newPassword, iter, salt: e2e.b64(salt),
      wrapped_pw: await seal(await pwKey(newPassword, salt, iter), raw, aad('mk-pw', r.id)),
      wrapped_rc: await seal(nk.wrap, raw, aad('mk-rc', r.id)),
      new_rc_auth: nk.auth,
      rc_display: await seal(await aesKey(raw, ['encrypt']), enc.encode(code), aad('rc-display', r.id))
    });
    return code; // the person must save this one: the old code no longer works
  }

  // ---- signing out: forget MK on this device, and the chat keys that the vault can give back ----
  async function wipeLocal() {
    memMK = null;
    try { await idb('readwrite', (s) => s.delete('mk')); } catch (e) {}
    const s = synced();
    s.forEach((n) => e2e.K.del(n));
    e2e.K.del('synced'); e2e.K.del('rcpending');
  }
  async function lock() { try { await syncKeys(); } catch (e) {} await wipeLocal(); }

  window.vault = {
    ok, onLogin, state, info, syncKeys, backup, sealKey, keyState, changePassword, revealCode, pendingCode, confirmCode,
    recover, lock, wipeLocal, codeText, codeBytes,
    setTransport(fn) { transport = fn; },
    // exposed for tests only
    _internals: { pickIter, seal, open }
  };
})();
