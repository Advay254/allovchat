// Android only. Keeps the messages the server's sync feed (GET /api/sync, see docs/sync.md) brings in, so a chat that was never
// opened on this phone can still be read offline, and tells the app whether anything changed so it only reloads the chat list then.
(function () {
  const A = window.AndroidApp;
  if (!A) return;
  const MAX_AGE = 8 * 864e5; // chats never live longer than 7 days
  let dbp = null;
  const db = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('allov-sync', 2);
    r.onupgradeneeded = (e) => {
      const d = r.result;
      if (e.oldVersion === 1) { r.transaction.objectStore('meta').clear(); r.transaction.objectStore('msgs').clear(); } // fetch everything again so chat settings are included
      if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta');
      if (!d.objectStoreNames.contains('msgs')) d.createObjectStore('msgs', { keyPath: 'id' }).createIndex('t', 'thread_id');
      if (!d.objectStoreNames.contains('threads')) d.createObjectStore('threads', { keyPath: 'id' });
    };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const tx = async (stores, mode, fn) => {
    const d = await db();
    return new Promise((res, rej) => { const t = d.transaction(stores, mode); const q = fn(t); t.oncomplete = () => res(q && 'result' in q ? q.result : undefined); t.onerror = t.onabort = () => rej(t.error); });
  };
  const getMeta = (k) => tx('meta', 'readonly', (t) => t.objectStore('meta').get(k)).catch(() => undefined);
  const byThread = (id) => tx('msgs', 'readonly', (t) => t.objectStore('msgs').index('t').getAll(id)).catch(() => []);
  const clearAll = () => tx(['msgs', 'meta', 'threads'], 'readwrite', (t) => { t.objectStore('msgs').clear(); t.objectStore('meta').clear(); t.objectStore('threads').clear(); });
  // A message keeps what the chat screen needs: who it replies to, its reactions, whether it was deleted, when it disappears, its attachment.
  const keep = (m) => ({ id: m.id, thread_id: m.thread_id, side: m.side, body: m.body, ts: m.ts, cid: m.cid, read: !!m.read, reply_to: m.reply_to || null, deleted: !!m.deleted, expires_at: m.expires_at || null, attach: m.attach || null, reactions: m.reactions || [] });
  const write = (msgs, gone, cursor, threads) => tx(['msgs', 'meta', 'threads'], 'readwrite', (t) => {
    const ms = t.objectStore('msgs'), ts = t.objectStore('threads');
    msgs.forEach((m) => ms.put(keep(m)));
    (threads || []).forEach((x) => ts.put({ id: x.id, pinned: !!x.pinned, muted: !!x.muted, disappear_secs: x.disappear_secs || 0 }));
    gone.forEach((id) => { ts.delete(id); const c = ms.index('t').openKeyCursor(IDBKeyRange.only(id)); c.onsuccess = () => { const cur = c.result; if (cur) { ms.delete(cur.primaryKey); cur.continue(); } }; });
    t.objectStore('meta').put(cursor, 'cursor');
  });
  const allThreads = () => tx('threads', 'readonly', (t) => t.objectStore('threads').getAll()).catch(() => []);
  const allMessages = () => tx('msgs', 'readonly', (t) => t.objectStore('msgs').getAll()).catch(() => []);

  // Asks the server for everything after the saved cursor, page by page, and saves it. Resolves to true if anything arrived.
  let running = null;
  function sync() {
    if (running) return running;
    running = (async () => {
      let cursor = (await getMeta('cursor')) || 0, changed = false, pages = 0, resets = 0;
      for (;;) {
        let r;
        try { const resp = await fetch('/api/sync?cursor=' + cursor + '&limit=200'); if (!resp.ok) break; r = await resp.json(); } catch (e) { break; }
        if (r.reset) { await clearAll(); cursor = 0; changed = true; if (++resets > 1) break; continue; }
        const msgs = r.messages || [], gone = r.gone || [];
        if (msgs.length || gone.length || (r.threads || []).length) changed = true;
        await write(msgs, gone, r.cursor, r.threads || []);
        cursor = r.cursor;
        if (!r.more || ++pages > 60) break;
      }
      return changed;
    })().finally(() => { running = null; });
    return running;
  }

  // Rebuilds a chat's state from the saved chat list and the messages kept here. `base` is the last full state saved for the chat, if any;
  // it still supplies what the sync feed doesn't carry (the reveal, privacy mode), while the messages come from here.
  async function synth(url, base) {
    const m = String(url).match(/^\/api\/(t|m)\/(\d+)\/state(?:\?|$)/); if (!m) return null;
    const id = Number(m[2]), msgs = (await byThread(id)).sort((a, b) => a.id - b.id);
    if (!msgs.length) return null;
    const out = msgs.filter((x) => !x.expires_at || new Date(x.expires_at) > new Date()).map((x) => ({ id: x.id, side: x.side, body: x.body, ts: x.ts, is_read: !!x.read, cid: x.cid, reply_to: x.reply_to, deleted: x.deleted, expires_at: x.expires_at, attach: x.attach, reactions: x.reactions }));
    if (base) { base.messages = out; return base; }
    const list = window.AllovCache && (await window.AllovCache.peek('/api/chats'));
    const t = list && list.find((x) => x.id === id && (x.role === 'owner') === (m[1] === 't'));
    if (!t) return null;
    return { peer: t.peer, label: t.label, slug: t.slug, link_id: t.link_id, status: t.status, side: t.role === 'owner' ? 'o' : 'v', messages: out, expires_at: t.expires_at,
      e2e: t.e2e, gpub: t.gpub, lpub: t.lpub, privacy: false, online: false, saved: t.role !== 'owner', disappear_secs: 0, reveal: { you: false, they: false, done: false, contact: '' } };
  }

  // Old rows go on start-up, and everything goes when the person signs out (native.js wipes the cache the same way).
  tx('msgs', 'readwrite', (t) => { const c = t.objectStore('msgs').openCursor(); c.onsuccess = () => { const cur = c.result; if (cur) { if (!cur.value.ts || Date.now() - new Date(cur.value.ts) > MAX_AGE) cur.delete(); cur.continue(); } }; return c; }).catch(() => {});
  // pinned, muted and the disappear timer of every chat, as the sync feed last said. Pin and mute follow the account to every device.
  const threadPrefs = async () => { const m = new Map(); (await allThreads()).forEach((t) => m.set(t.id, t)); return m; };
  window.AllovOffline = { sync, synth, clear: clearAll, threadPrefs, allMessages };
})();
