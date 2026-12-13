// Loaded only by the Android app (android/app-ui/app.html). The website never uses it.
// The Android app's screens: Home, Chats, Links and Settings, wired to the real server. The conversation itself is chat.js,
// and keys, recovery and permissions use the same scripts as the website (vault.js, vaultui.js). Only the look is the app's own.
(function () {
  const A = window.AndroidApp;
  // The conversation code (chat.js) is loaded the first time a chat opens, so it isn't parsed while the app starts. It brings its own
  // api(), which is the same as this one, so the screens work before it arrives.
  if (!window.api) window.api = async (path, body) => {
    const r = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    let j = {}; try { j = await r.json(); } catch (e) {}
    if (!r.ok) { const er = new Error(j.error || 'Something went wrong'); er.status = r.status; throw er; }
    return j;
  };
  let chatCode = null;
  const loadScript = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = () => res(); s.onerror = () => rej(new Error('The chat screen could not be loaded')); document.head.append(s); });
  const needChat = () => chatCode || (chatCode = (async () => { if (!window.mountChat) await loadScript('/static/chat.js'); if (!window.ChatRich) await loadScript('/static/chat-rich.js'); })().catch((e) => { chatCode = null; throw e; }));
  const peek = (u) => (window.AllovCache ? window.AllovCache.peek(u) : Promise.resolve(null));
  const $ = (id) => document.getElementById(id);
  const el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
  const I = (n, c) => '<svg class="i' + (c ? ' ' + c : '') + '" aria-hidden="true"><use href="#i-' + n + '"/></svg>';
  const TABS = [['home', 'Home', 'home'], ['chats', 'Chats', 'chat'], ['links', 'Links', 'link'], ['settings', 'Settings', 'set']];
  const TTL = [[1, '1 hour'], [6, '6 hours'], [24, '24 hours'], [72, '3 days'], [168, '7 days']];
  const ttlText = (h) => (TTL.find((x) => x[0] === h) || [0, h + ' hours'])[1];
  const te = new TextEncoder(), td = new TextDecoder();
  let pub = {}, me = '', tab = 'home', cur = null, filter = 'all', query = '', chats = [], links = [], chatsLoaded = false, linksLoaded = false, linkCid = null, busy = false;
  // Pinned and muted chats are saved in the account, so they follow you to every device (the sync feed carries them).
  let tp = new Map();
  const isPinned = (t) => !!(tp.get(t.id) && tp.get(t.id).pinned), isMuted = (t) => !!(tp.get(t.id) && tp.get(t.id).muted);
  const loadPrefs = async () => { if (window.AllovOffline) { try { tp = await window.AllovOffline.threadPrefs(); } catch (e) {} } };
  const origin = () => pub.base_url || (A && A.server()) || location.origin;
  const host = () => { try { return new URL(origin()).host; } catch (e) { return location.host; } };

  const ago = (ts) => { const s = (Date.now() - new Date(ts)) / 1000; if (s < 60) return 'now'; if (s < 3600) return Math.floor(s / 60) + 'm'; if (s < 86400) return Math.floor(s / 3600) + 'h'; return Math.floor(s / 86400) + 'd'; };
  const initials = (n) => { const w = String(n || '?').trim().split(/\s+/); return (w.length > 1 ? w[0][0] + w[1][0] : (w[0] || '?').slice(0, 2)).toUpperCase(); };
  const hue = (n) => { let h = 0; for (const c of n || '?') h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 2 ? 'av y' : 'av'; };
  const greet = () => { const h = new Date().getHours(); return h < 5 ? 'Good evening' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; };
  const skel = (n) => { const f = document.createDocumentFragment(); for (let i = 0; i < n; i++) { const r = el('div', 'row-item static'), a = el('span', 'av'), b = el('div', 't'), l1 = el('div', 'sk'), l2 = el('div', 'sk'); r.setAttribute('aria-busy', 'true'); l1.style.width = '55%'; l2.style.cssText = 'width:80%;margin-top:8px'; b.append(l1, l2); r.append(a, b); f.append(r); } return f; };

  // ---------- tabs ----------
  function buildTabs() {
    const nav = $('tabbar');
    TABS.forEach(([k, t, i]) => {
      const b = el('button', 'tab'); b.id = 't-' + k; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(k === tab));
      b.innerHTML = '<span class="pill">' + I(i) + '</span>' + t; b.onclick = () => setTab(k); nav.append(b);
    });
  }
  function setTab(k) {
    if (k === tab) return;
    tab = k; document.body.dataset.tab = k;
    TABS.forEach(([n]) => { $('tab-' + n).hidden = n !== k; $('t-' + n).setAttribute('aria-selected', String(n === k)); });
    if (k === 'home') paintHome(); else if (k === 'chats') paintChats(); else if (k === 'links') loadLinks(); else renderSettings();
  }
  function setBadge(n) {
    const t = $('t-chats').querySelector('.pill'); let b = t.querySelector('.badge');
    if (n > 0) { if (!b) { b = el('span', 'badge'); t.append(b); } b.textContent = n > 99 ? '99+' : n; b.setAttribute('aria-label', n + ' unread'); } else if (b) b.remove();
  }

  // ---------- chats ----------
  // Previews are decrypted here. Derived keys are remembered so a refresh doesn't redo the maths.
  const kc = new Map();
  async function keyFor(t) {
    const own = t.role === 'owner', ent = own ? e2e.K.get('link:' + t.link_id) : e2e.K.get('g:' + t.slug), theirs = own ? t.gpub : t.lpub;
    if (!ent || !ent.priv) return null;
    const ck = t.id + '|' + theirs; let k = kc.get(ck);
    if (!k) { k = await e2e.shared(ent.priv, theirs); kc.set(ck, k); }
    return k;
  }
  async function previewOf(t) {
    if (!t.e2e) return t.preview;
    try { const k = await keyFor(t); return k ? await e2e.open(k, t.preview, t.last_side) : 'Locked on this device'; } catch (e) { return 'Locked on this device'; }
  }
  // A message written offline waits on the phone. The list says so, in the words the person wrote.
  async function queuedOf(t) {
    if (!A || typeof A.pendingFor !== 'function') return '';
    let q = []; try { q = JSON.parse(A.pendingFor((t.role === 'owner' ? '/api/t/' : '/api/m/') + t.id + '/send') || '[]'); } catch (e) { return ''; }
    if (!q.length) return '';
    try {
      const b = JSON.parse(q[q.length - 1].body).body;
      if (!t.e2e) return b;
      const k = await keyFor(t); return k ? await e2e.open(k, b, t.role === 'owner' ? 'o' : 'v') : '';
    } catch (e) { return ''; }
  }
  function rowEl(t) {
    const own = t.role === 'owner', b = el('button', 'row-item'), m = el('div', 't'), nm = el('b', null, t.peer), p = el('span', 'p'), r = el('span', 'r');
    if (!own) nm.append(' ', el('span', 'chip', 'Joined'));
    if (isPinned(t)) { const pn = el('span'); pn.innerHTML = I('pin', 's'); pn.setAttribute('role', 'img'); pn.setAttribute('aria-label', 'Pinned'); nm.append(' ', pn); }
    if (isMuted(t)) { const mu = el('span'); mu.innerHTML = I('mute', 's'); mu.setAttribute('role', 'img'); mu.setAttribute('aria-label', 'Muted'); nm.append(' ', mu); }
    if (t.queued) { p.innerHTML = I('clock', 's'); p.append('Sending: ' + (t.queued === true ? 'waiting for a connection' : t.queued)); }
    else p.append(t.label + ' \u00b7 ' + (own && t.status === 'pending' ? 'Request: ' : '') + (t.text || ''));
    m.append(nm, p);
    const tm = el('time', null, ago(t.last_at)); r.append(tm);
    if (t.unread > 0) { const bd = el('span', 'badge', t.unread > 99 ? '99+' : String(t.unread)); bd.setAttribute('aria-label', t.unread + ' unread'); r.append(bd); }
    else if (own && t.status === 'pending') { const d = el('span', 'dot'); d.setAttribute('role', 'img'); d.setAttribute('aria-label', 'New request'); r.append(d); }
    b.append(el('span', hue(t.peer), initials(t.peer)), m, r);
    let timer = 0, held = false;
    const down = () => { held = false; timer = setTimeout(() => { held = true; haptic('select'); rowMenu(t); }, 600); };
    const up = () => clearTimeout(timer);
    b.addEventListener('touchstart', down, { passive: true }); b.addEventListener('touchend', up); b.addEventListener('touchmove', up, { passive: true }); b.addEventListener('touchcancel', up);
    b.addEventListener('contextmenu', (e) => e.preventDefault());
    b.onclick = () => { if (held) { held = false; return; } openChat(t); };
    return b;
  }
  function emptyList(text, sub) {
    const d = el('div', 'empty');
    d.innerHTML = '<svg width="96" height="72" viewBox="0 0 96 72" fill="none" aria-hidden="true"><rect x="6" y="6" width="56" height="34" rx="12" fill="#E9EFFA"/><rect x="34" y="32" width="56" height="34" rx="12" fill="#183FAD"/><circle cx="48" cy="49" r="3" fill="#fff"/><circle cx="62" cy="49" r="3" fill="#fff"/><circle cx="76" cy="49" r="3" fill="#fff"/></svg>';
    d.append(el('p', null, text)); if (sub) d.append(el('p', 'mut', sub)); return d;
  }
  // Press and hold a chat: pin it to the top, or mute it. Both are kept in the account.
  function rowMenu(t) {
    sheet(t.peer, (box, close) => {
      const list = el('div', 'opts');
      const add = (label, patch) => { const b = el('button', 'btn soft wide', label); b.type = 'button'; b.onclick = async () => { close(); await setChatPref(t, patch); }; list.append(b); };
      add(isPinned(t) ? 'Unpin' : 'Pin to the top', { pinned: !isPinned(t) });
      add(isMuted(t) ? 'Unmute' : 'Mute notifications', { muted: !isMuted(t) });
      box.append(list);
    });
  }
  async function setChatPref(t, patch) {
    const old = tp.get(t.id) || { id: t.id, pinned: false, muted: false };
    tp.set(t.id, Object.assign({}, old, patch)); paintChats(); paintHome(); // shown at once, and put back if the server says no
    try { await api('/api/chats/' + t.id + '/prefs', patch); toast(patch.pinned === true ? 'Pinned' : patch.pinned === false ? 'Unpinned' : patch.muted ? 'Muted' : 'Unmuted'); }
    catch (e) { tp.set(t.id, old); paintChats(); paintHome(); toast(e.message); }
  }
  // Search inside messages: the saved messages are opened here, on the phone, and matched against what was typed. Nothing is sent anywhere.
  let hits = [], hitTimer = 0; const plain = new Map();
  async function searchMessages(q) {
    if (!window.AllovOffline || q.length < 2) { hits = []; return; }
    const all = await window.AllovOffline.allMessages(), by = new Map(chats.map((t) => [t.id, t])), lq = q.toLowerCase(), out = [];
    all.sort((a, b) => new Date(b.ts) - new Date(a.ts));
    for (const m of all) {
      const t = by.get(m.thread_id); if (!t || m.deleted) continue;
      let txt = plain.get(m.id);
      if (txt === undefined) {
        try { const raw = t.e2e ? await (async () => { const k = await keyFor(t); return k ? e2e.open(k, m.body, m.side) : ''; })() : m.body; txt = ChatEnv.unpack(raw).text; } catch (e) { txt = ''; }
        plain.set(m.id, txt);
      }
      if (txt && txt.toLowerCase().includes(lq)) { out.push({ t, text: txt, ts: m.ts, id: m.id }); if (out.length >= 30) break; }
    }
    hits = out;
  }
  function hitRow(h) {
    const b = el('button', 'row-item'), m = el('div', 't'), p = el('span', 'p'), r = el('span', 'r');
    const i = h.text.toLowerCase().indexOf(query.trim().toLowerCase()), from = Math.max(0, i - 24);
    p.textContent = (from ? '\u2026' : '') + h.text.slice(from, from + 90);
    m.append(el('b', null, h.t.peer + ' \u00b7 ' + h.t.label), p); r.append(el('time', null, ago(h.ts)));
    b.append(el('span', hue(h.t.peer), initials(h.t.peer)), m, r); b.onclick = () => openChat(h.t); return b;
  }
  function paintChats() {
    const box = $('threads'); if (!box) return;
    const unread = chats.filter((t) => t.unread > 0).length;
    const chips = $('chips'); chips.textContent = '';
    [['all', 'All'], ['unread', unread ? 'Unread ' + unread : 'Unread'], ['pinned', 'Pinned'], ['guests', 'Guests']].forEach(([k, t]) => {
      const b = el('button', null, t); b.type = 'button'; b.setAttribute('aria-pressed', String(filter === k)); b.onclick = () => { filter = k; paintChats(); }; chips.append(b);
    });
    box.textContent = '';
    if (!chatsLoaded) { box.append(skel(4)); return; }
    const q = query.trim().toLowerCase();
    const shown = chats.filter((t) => (filter === 'all' || (filter === 'unread' && t.unread > 0) || (filter === 'pinned' && isPinned(t)) || (filter === 'guests' && t.role === 'owner'))
      && (!q || (t.peer + ' ' + t.label + ' ' + (t.text || '')).toLowerCase().includes(q)));
    shown.sort((a, b) => (isPinned(b) - isPinned(a)) || (new Date(b.last_at) - new Date(a.last_at)));
    if (!shown.length && !(q && hits.length)) box.append(chats.length ? emptyList(q ? 'No chats match that.' : filter === 'pinned' ? 'Nothing pinned yet.' : 'Nothing here.', filter === 'pinned' ? 'Press and hold a chat to pin it.' : '') : emptyList('No chats yet. Make a link and share it to get started.'));
    shown.forEach((t) => box.append(rowEl(t)));
    if (q && hits.length) { const h = el('h2', null, 'In messages'); h.style.cssText = 'font-size:15px;color:var(--mut);margin:16px 0 4px'; box.append(h); hits.forEach((x) => box.append(hitRow(x))); }
  }
  const decorate = (ts) => Promise.all(ts.map(async (t) => { t.text = t.preview ? await previewOf(t) : ''; t.queued = await queuedOf(t) || false; }));
  const unreadBadge = (ts) => ts.reduce((n, t) => n + (isMuted(t) ? 0 : Number(t.unread)), 0) + ts.filter((t) => t.role === 'owner' && t.status === 'pending').length;
  let inflight = false;
  async function loadChats() {
    if (inflight) return; inflight = true;
    try {
      let ts; try { ts = await api('/api/chats'); } catch (e) { if (e.status === 401) location.replace('/app'); return; }
      await decorate(ts); await loadPrefs();
      chats = ts; chatsLoaded = true; setBadge(unreadBadge(ts));
      paintChats(); paintHome();
    } finally { inflight = false; }
  }
  const loadChatsSoon = debounce(loadChats, 400);
  window.addEventListener('allov:flushed', loadChatsSoon);
  // Every few seconds the sync feed says whether anything changed. The chat list is only fetched again when it did,
  // and the same call saves the new messages on the phone so those chats can be read offline.
  const poll = () => setTimeout(async () => {
    try {
      let changed = true;
      if (window.AllovOffline) { try { changed = await window.AllovOffline.sync(); } catch (e) {} }
      if (changed) await loadChats();
    } catch (e) { /* try again next time */ }
    poll();
  }, document.hidden ? 30000 : 8000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { loadChatsSoon(); paintConn(); } });
  async function openChat(t) {
    cur = t.id; haptic('select'); document.body.classList.add('chat-open');
    try { await needChat(); } catch (e) { toast(e.message); closeChat(); return; }
    if (cur !== t.id) return; // closed again while the code was loading
    mountChat($('chatview'), (t.role === 'owner' ? '/api/t/' : '/api/m/') + t.id, t.role === 'owner' ? 'o' : 'v', closeChat, closeChat, { rich: true });
    loadChatsSoon();
  }
  function closeChat() {
    cur = null; document.body.classList.remove('chat-open');
    if (window._es) { window._es.close(); window._es = null; }
    clearInterval(window._exp); loadChatsSoon();
  }

  // ---------- home ----------
  function connWord() {
    if (A && typeof A.connection === 'function') { try { return A.connection(); } catch (e) {} }
    return navigator.onLine ? 'connected' : 'offline';
  }
  function paintConn() {
    const w = connWord(), d = document.querySelector('#home .dot-live'), t = document.querySelector('#home .conn-word'); if (!d || !t) return;
    d.className = 'dot-live' + (w === 'connected' ? '' : w === 'reconnecting' ? ' wait' : ' off');
    t.textContent = w === 'connected' ? 'Connected' : w === 'reconnecting' ? 'Reconnecting' : 'Offline';
  }
  setInterval(() => { if (tab === 'home' && !document.hidden) paintConn(); }, 3000);
  window.addEventListener('online', paintConn); window.addEventListener('offline', paintConn);
  async function paintHome() {
    const box = $('home'); if (!box || tab !== 'home') return;
    box.textContent = '';
    const head = el('div', 'head'), who = el('div'), av = el('span', 'av', initials(me).slice(0, 1));
    who.append(el('p', 'mut', greet()), el('h1', null, 'Welcome back')); av.setAttribute('aria-hidden', 'true'); head.append(who, av);
    const panel = el('div', 'pn blue'), r1 = el('div', 'row'), c = el('b'), ks = el('span', 'chip');
    r1.style.cssText = 'justify-content:space-between;flex-wrap:nowrap'; c.style.cssText = 'display:flex;align-items:center;gap:8px';
    c.innerHTML = '<i class="dot-live"></i><span class="conn-word"></span>'; ks.innerHTML = I('key', 's') + '<span>Keys</span>';
    r1.append(c, ks); panel.append(r1, el('p', null, host())); panel.lastChild.style.cssText = 'margin-top:6px;opacity:.85;font-size:13px';
    const stats = el('div', 'stats'), un = chats.reduce((n, t) => n + Number(t.unread), 0), act = links.filter((l) => l.active).length;
    [[chatsLoaded ? un : '', 'Unread messages'], [linksLoaded ? act : '', 'Active links']].forEach(([v, l]) => { const p = el('div', 'pn'), n = el('h1', null, String(v)); if (v === '') { n.append(el('span', 'sk')); n.firstChild.style.cssText = 'display:block;width:40%;height:28px'; } p.append(n, el('span', 'mut', l)); stats.append(p); });
    const cta = el('button', 'btn ye wide'); cta.innerHTML = I('plus') + 'Create a chat link'; cta.style.marginTop = '16px';
    cta.onclick = () => { setTab('links'); setTimeout(() => $('ll').focus(), 100); };
    const list = el('div', 'list');
    if (!chatsLoaded) list.append(skel(3));
    else if (!chats.length) list.append(emptyList('No chats yet.', 'Share a link and they will show up here.'));
    else chats.slice().sort((a, b) => (isPinned(b) - isPinned(a)) || (new Date(b.last_at) - new Date(a.last_at))).slice(0, 3).forEach((t) => list.append(rowEl(t)));
    box.append(head, panel, stats, cta, el('h2', null, 'Recent'), list); box.lastChild.previousSibling.style.marginTop = '24px';
    paintConn();
    let vs = 'unsupported'; try { vs = await vault.state(); } catch (e) {}
    if (vs === 'ready') ks.lastChild.textContent = 'Keys restored';
    else if (vs === 'locked' || vs === 'none') { ks.className = 'chip warn'; ks.lastChild.textContent = vs === 'none' ? 'Keys not backed up' : 'Keys locked'; ks.style.cssText = 'background:rgba(255,255,255,.9);color:#6B4E00'; ks.setAttribute('role', 'button'); ks.tabIndex = 0; ks.onclick = async () => { if (await vaultui.ensure()) { await vault.syncKeys().catch(() => {}); loadChatsSoon(); loadLinks(); paintHome(); } }; }
    else ks.hidden = true;
  }

  // ---------- links ----------
  // Each link has a key pair made on this phone. The public half is published, the private half stays here and is backed up to the account's vault.
  async function ensureKeys(ls) {
    if (!e2e.ok) return;
    for (const l of ls) {
      if (l.pubkey) continue;
      const make = async () => {
        let ent = e2e.K.get('link:' + l.id);
        if (!ent) { const p = await e2e.newPair(); ent = { priv: p.priv, pub: p.pub }; e2e.K.set('link:' + l.id, ent); }
        try { await api('/api/links/' + l.id + '/key', { pub: ent.pub }); l.pubkey = ent.pub; vault.backup('link', l.id, ent); } catch (er) {}
      };
      if (navigator.locks) await navigator.locks.request('e2e-link-' + l.id, make); else await make();
    }
  }
  const hasKey = (l) => { const k = e2e.K.get('link:' + l.id); return !!(k && k.pub === l.pubkey); };
  function keySheet(l) {
    sheet('Encryption key', (box, close) => {
      box.append(el('p', 'fine', 'Chats on this link are end-to-end encrypted with a key that lives on this phone, and in your account\u2019s key vault. You can also back it up by hand. Anyone with this key can read these chats, so keep it private.'));
      if (hasKey(l)) {
        const t = el('textarea'); t.readOnly = true; t.rows = 4; t.value = e2e.b64(te.encode(JSON.stringify(e2e.K.get('link:' + l.id))));
        const cp = el('button', 'btn wide', 'Copy key'); cp.onclick = async () => { try { await navigator.clipboard.writeText(t.value); cp.textContent = 'Copied'; haptic('success'); } catch (e) { toast('Couldn\u2019t copy that'); } };
        box.append(t, cp);
      }
      const t2 = el('textarea'); t2.rows = 3; t2.placeholder = 'Paste a key here to restore it'; const rs = el('button', 'btn soft wide', 'Restore key');
      rs.onclick = () => { try { const k = JSON.parse(td.decode(e2e.unb64(t2.value.trim()))); if (!k || !k.priv || k.pub !== l.pubkey) throw 0; e2e.K.set('link:' + l.id, k); haptic('success'); toast('Key restored'); close(); loadLinks(); loadChatsSoon(); } catch (e) { toast('That key doesn\u2019t match this link'); shake(t2); } };
      box.append(t2, rs);
    });
  }
  function qrSheet(l) {
    const u = origin() + '/l/' + l.slug;
    sheet('QR code', (box) => {
      const qr = el('div', 'qr'), img = new Image(); img.width = 220; img.height = 220; img.alt = 'QR code for ' + l.label; img.src = '/api/links/' + l.id + '/qr.png'; qr.append(img);
      const cp = el('button', 'btn wide', 'Copy link'); cp.onclick = async () => { try { await navigator.clipboard.writeText(u); cp.textContent = 'Copied'; haptic('success'); } catch (e) { toast('Couldn\u2019t copy that'); } };
      box.append(qr, el('p', 'fine center', u.replace(/^https?:\/\//, '')), cp);
    });
  }
  function editSheet(l) {
    sheet('Edit link', (box, close) => {
      const f = el('form'); f.style.cssText = 'display:flex;flex-direction:column;gap:12px';
      const mk = (lab, inp) => { const w = el('label', 'field', lab); w.style.marginTop = '0'; w.append(inp); f.append(w); return inp; };
      const label = mk('Name', el('input')); label.value = l.label; label.maxLength = 60; label.required = true;
      const welcome = mk('Welcome message guests see', el('textarea')); welcome.value = l.welcome; welcome.rows = 3; welcome.maxLength = 280;
      const about = mk('What you are chatting about (optional)', el('input')); about.value = l.about; about.maxLength = 120;
      const ttl = mk('Chats on this link are deleted after', el('select')); TTL.forEach(([h, t]) => ttl.append(new Option(t, h))); ttl.value = l.ttl_hours;
      const auto = mk('Auto-reply for new requests (optional)', el('input')); auto.value = l.autoreply; auto.maxLength = 200;
      const hrs = () => { const s = el('select'); s.append(new Option('Off', -1)); for (let h = 0; h < 24; h++) s.append(new Option(String(h).padStart(2, '0') + ':00', h)); return s; };
      const qs = mk('Quiet hours start', hrs()); qs.value = l.quiet_start; const qe = mk('Quiet hours end', hrs()); qe.value = l.quiet_end;
      const err = el('p', 'err'); err.hidden = true; err.setAttribute('role', 'alert');
      const row = el('div', 'row'), x = el('button', 'btn soft', 'Cancel'), ok = el('button', 'btn', 'Save'); ok.type = 'submit'; x.type = 'button'; x.onclick = close; row.append(x, ok); f.append(err, row);
      f.onsubmit = async (e) => {
        e.preventDefault(); ok.setAttribute('aria-busy', 'true');
        try { await api('/api/links/' + l.id + '/edit', { label: label.value, welcome: welcome.value, about: about.value, autoreply: auto.value, quiet_start: +qs.value, quiet_end: +qe.value, tz: new Date().getTimezoneOffset(), ttl_hours: +ttl.value }); haptic('success'); close(); loadLinks(); }
        catch (er) { ok.removeAttribute('aria-busy'); err.textContent = er.message; err.hidden = false; shake(f); }
      };
      box.append(f);
    });
  }
  function linkCard(l) {
    const u = host() + '/l/' + l.slug, c = el('div', 'pn link-card'), top = el('div', 'top'), nm = el('b', null, l.label), chip = el('span', 'chip ' + (l.active ? 'ok' : 'warn'), l.active ? 'Active' : 'Paused');
    if (l.pubkey && !hasKey(l)) { const kt = el('span', 'chip warn', 'Key missing here'); kt.style.marginLeft = '6px'; nm.append(kt); }
    top.append(nm, chip);
    const sub = el('p', 'mut', u + ' \u00b7 ' + l.chats + (l.chats === 1 ? ' chat' : ' chats') + ' \u00b7 ends after ' + ttlText(l.ttl_hours)); sub.style.margin = '4px 0 12px'; sub.style.wordBreak = 'break-all';
    const row = el('div', 'row'), cp = el('button', 'btn sm'), qr = el('button', 'btn sm out'), mb = el('button', 'icon-btn');
    cp.innerHTML = I('cp', 's') + 'Copy'; qr.innerHTML = I('qr', 's') + 'QR code'; mb.innerHTML = I('more'); mb.setAttribute('aria-label', 'Link options'); mb.setAttribute('aria-haspopup', 'menu'); mb.style.marginLeft = 'auto';
    cp.onclick = async () => { try { await navigator.clipboard.writeText(origin() + '/l/' + l.slug); cp.lastChild.textContent = 'Copied'; haptic('success'); setTimeout(() => { cp.lastChild.textContent = 'Copy'; }, 1500); } catch (e) { toast('Couldn\u2019t copy that'); } };
    qr.onclick = () => qrSheet(l);
    mb.onclick = () => popover(mb, (pop, close) => {
      menuItem(pop, close, 'edit', 'Edit details', () => editSheet(l));
      menuItem(pop, close, 'key', 'Encryption key', () => keySheet(l));
      menuItem(pop, close, l.active ? 'block' : 'check', l.active ? 'Pause link' : 'Resume link', async () => { await api('/api/links/' + l.id + '/active', { on: !l.active }); loadLinks(); });
      menuItem(pop, close, 'trash', 'Delete link', () => confirmSheet('Delete this link?', 'The link and all of its chats will be removed.', 'Delete link', async () => { await api('/api/links/' + l.id + '/delete', {}); e2e.K.del('link:' + l.id); loadLinks(); loadChatsSoon(); }), true);
    });
    row.append(cp, qr, mb); c.append(top, sub, row); return c;
  }
  async function loadLinks() {
    const box = $('links'); let ls;
    if (!linksLoaded) { box.textContent = ''; box.append(skel(2)); }
    try { ls = await api('/api/links'); } catch (e) { return; }
    await ensureKeys(ls); links = ls; linksLoaded = true;
    box.textContent = '';
    if (!ls.length) box.append(emptyList('Create your first link above, then share it anywhere.'));
    ls.forEach((l) => box.append(linkCard(l)));
    if (tab === 'home') paintHome();
  }
  $('lf').onsubmit = async (e) => {
    e.preventDefault(); if (busy) return; busy = true; $('lerr').hidden = true; linkCid = linkCid || e2e.rand(16);
    try { await api('/api/links', { label: $('ll').value, cid: linkCid }); linkCid = null; $('ll').value = ''; haptic('success'); await loadLinks(); }
    catch (er) { $('lerr').textContent = er.message; $('lerr').hidden = false; shake($('lf')); }
    busy = false;
  };

  // ---------- settings ----------
  const WORD = { granted: 'Allowed', denied: 'Not allowed, alerts may be delayed', blocked: 'Blocked. Grant opens your phone\u2019s settings for allovchat' };
  async function renderSettings() {
    const box = $('settings'); if (!box || tab !== 'settings') return;
    const frag = document.createDocumentFragment();
    const group = (title) => { const g = el('div', 'grp'), c = el('div', 'card'); if (title) g.append(el('h2', null, title)); g.append(c); frag.append(g); return c; };
    const set = (icon, title, sub, right, onclick) => {
      const r = el(onclick ? 'button' : 'div', 'set'); if (onclick) { r.type = 'button'; r.onclick = onclick; }
      if (icon) r.insertAdjacentHTML('beforeend', I(icon));
      const t = el('div', 't', title); if (sub) t.append(el('span', null, sub)); r.append(t); if (right) r.append(right); else if (onclick) r.insertAdjacentHTML('beforeend', I('chev'));
      return r;
    };
    let vs = 'unsupported'; try { vs = await vault.state(); } catch (e) {}
    const acct = el('div', 'pn'); acct.style.cssText = 'display:flex;gap:14px;align-items:center';
    const key = el('span', 'chip ' + (vs === 'ready' ? 'ok' : 'warn')); key.innerHTML = I('key', 's') + '<span></span>'; key.lastChild.textContent = vs === 'ready' ? 'Keys on this device' : vs === 'none' ? 'Keys not backed up' : vs === 'locked' ? 'Keys locked' : 'Keys here only';
    const who = el('div', 'grow'); who.append(el('b', null, me), el('div', 'mut', host()));
    const av = el('span', 'av', initials(me).slice(0, 1)); av.style.cssText = 'width:56px;height:56px;font-size:20px';
    acct.append(av, who, key); frag.append(acct);

    const sec = group('Security');
    if (vs === 'locked' || vs === 'none') { const b = el('button', 'btn sm', vs === 'none' ? 'Turn on' : 'Unlock'); b.onclick = async () => { if (await vaultui.ensure()) { await vault.syncKeys().catch(() => {}); renderSettings(); loadLinks(); loadChatsSoon(); } }; sec.append(set('key', 'Chat keys', vs === 'none' ? 'Not backed up yet. Back them up to read your chats on any device' : 'Locked on this device. Unlock them with your password', b)); }
    if (vs === 'ready' || vs === 'locked') {
      sec.append(set('key', 'Recovery code', 'Restore chats if you forget your password', null, () => vaultui.viewCodeSheet()));
      sec.append(set('lock', 'Password', 'Change it without losing any chats', null, () => vaultui.changePasswordSheet()));
    }

    const hasStay = A && typeof A.notificationsOn === 'function';
    const note = group('Notifications');
    if (hasStay) note.append(set('link', 'Stay connected', 'Keeps a quiet connection open so alerts arrive when the app is closed', switchEl(A.notificationsOn(), async (v) => { if (v) A.enableNotifications(); else A.disableNotifications(); return true; }, 'Stay connected')));
    else note.append(set('bell', 'Notifications', 'Use the website in a browser to turn these on'));

    if (A && typeof A.permissions === 'function') {
      let p = null; try { p = JSON.parse(A.permissions()); } catch (e) {}
      if (p) {
        const pg = group('Permissions');
        [['notifications', 'bell', 'Notifications'], ['battery', 'bat', 'Run in background']].forEach(([k, ic, name]) => {
          const st = p[k]; let right;
          if (st === 'granted') right = el('span', 'chip ok', 'On');
          else { right = el('button', 'btn sm', 'Grant'); right.type = 'button'; right.setAttribute('aria-label', 'Grant ' + name); right.onclick = () => A.grantPermission(k); }
          pg.append(set(ic, name, WORD[st] || st, right));
        });
      }
    }

    const priv = group('Chat privacy');
    priv.append(set(null, 'Privacy mode by default', 'Hide your typing, read receipts and online status in new chats. You won\u2019t see theirs either.', switchEl(localStorage.getItem('privacy') === '1', (v) => { localStorage.setItem('privacy', v ? '1' : '0'); return true; }, 'Privacy mode by default')));
    priv.append(set(null, 'Haptics', 'Short vibrations on phones that support them', switchEl(localStorage.getItem('haptics') !== '0', (v) => { localStorage.setItem('haptics', v ? '1' : '0'); if (v) haptic('success'); return true; }, 'Haptics')));
    let n = 0; try { n = (await api('/api/blocks')).count; } catch (e) {}
    const bl = el('button', 'btn soft sm', 'Clear'); bl.onclick = () => confirmSheet('Clear blocked guests?', 'They will be able to start chats with you again.', 'Clear all', async () => { await api('/api/blocks/clear', {}); renderSettings(); });
    priv.append(set(null, 'Blocked guests', n ? n + (n === 1 ? ' person' : ' people') : 'Nobody blocked', n ? bl : null));

    const acc = group('Account');
    const so = el('button', 'btn soft sm', 'Log out'); so.onclick = async () => { so.setAttribute('aria-busy', 'true'); await vault.lock(); await api('/api/logout', {}); location.replace('/app'); };
    acc.append(set(null, 'Signed in as ' + me, null, so));
    const del = el('button', 'btn leave sm', 'Delete account'); del.onclick = deleteStepOne;
    acc.append(set(null, 'Delete account', 'Permanently remove your account, links and chats.', del));

    const foot = el('p', 'mut center'); foot.style.marginTop = '22px'; foot.append('allovchat \u00b7 '); const a = el('a', null, 'Open source'); a.href = 'https://github.com/Advay254/allovchat'; a.target = '_blank'; a.rel = 'noopener'; foot.append(a); frag.append(foot);
    box.textContent = ''; box.append(frag);
  }
  window.addEventListener('allov:perms', () => { if (tab === 'settings') renderSettings(); });

  // Deleting an account takes two steps, and the server checks the password and the typed word again.
  function deleteStepOne() {
    sheet('Delete your account?', (box, close) => {
      const ul = el('ul'); ul.style.cssText = 'margin:0 0 12px;padding-left:20px;line-height:1.7';
      ['Your account and every sign-in session', 'Every link you made, and every chat on those links, for both people', 'Your list of blocked guests'].forEach((t) => ul.append(el('li', null, t)));
      const row = el('div', 'row'), no = el('button', 'btn soft', 'Cancel'), go = el('button', 'btn leave', 'Continue');
      no.onclick = close; go.onclick = () => { close(); setTimeout(deleteStepTwo, 260); }; row.append(no, go);
      box.append(el('p', null, 'This permanently deletes:'), ul, el('p', 'fine', 'This cannot be undone. Nobody, including us, can bring it back.'), row);
    });
  }
  function deleteStepTwo() {
    sheet('Confirm deletion', (box, close) => {
      const l1 = el('label', 'field', 'Type DELETE to confirm'), t = el('input'); t.autocomplete = 'off'; t.autocapitalize = 'characters'; t.spellcheck = false; l1.append(t);
      const l2 = el('label', 'field', 'Your password'), p = el('input'); p.type = 'password'; p.autocomplete = 'current-password'; l2.append(p);
      const err = el('p', 'err'); err.hidden = true; err.setAttribute('role', 'alert');
      const row = el('div', 'row'), no = el('button', 'btn soft', 'Cancel'), go = el('button', 'btn leave', 'Delete my account'); go.disabled = true;
      const ready = () => { go.disabled = t.value.trim() !== 'DELETE' || !p.value; }; t.oninput = ready; p.oninput = ready; no.onclick = close;
      go.onclick = async () => {
        go.disabled = true; err.hidden = true;
        try { await api('/api/account/delete', { password: p.value, confirm: t.value.trim() }); haptic('warn'); close(); toast('Your account has been deleted.'); setTimeout(() => location.replace('/app'), 900); }
        catch (e) { err.textContent = e.message; err.hidden = false; ready(); shake(box); }
      };
      row.append(no, go); box.append(el('p', null, 'This is the last step. Your account and everything on it will be deleted right away.'), l1, l2, err, row);
    });
  }

  // ---------- search ----------
  $('srchbtn').onclick = () => {
    const open = $('srchbox').hidden; $('srchbox').hidden = !open; $('srchbtn').setAttribute('aria-expanded', String(open));
    if (open) $('srchin').focus(); else { $('srchin').value = ''; query = ''; hits = []; paintChats(); }
  };
  $('srchin').oninput = (e) => {
    query = e.target.value; paintChats(); clearTimeout(hitTimer);
    hitTimer = setTimeout(async () => { const q = query.trim(); await searchMessages(q); if (q === query.trim()) paintChats(); }, 250);
  };

  // ---------- start ----------
  // Opens from what the phone saved last time, so the screen is there at once, then brings it up to date from the server.
  // Only the very first start, with nothing saved yet, waits for the network and shows placeholders.
  let entered = false;
  function enter() {
    if (entered) return; entered = true;
    $('shell').hidden = false; document.body.dataset.tab = tab; buildTabs(); paintHome(); paintChats();
    performance.mark('allov:shell');
    window.dispatchEvent(new Event('allov:shell'));
  }
  async function boot() {
    performance.mark('allov:boot');
    const [cp, cm, cc, cl] = await Promise.all([peek('/api/public'), peek('/api/me'), peek('/api/chats'), peek('/api/links')]);
    if (cm && cm.username) {
      pub = cp || {}; me = cm.username;
      if (cl) { links = cl; linksLoaded = true; }
      if (cc) { try { await decorate(cc); await loadPrefs(); chats = cc; chatsLoaded = true; setBadge(unreadBadge(cc)); } catch (e) {} }
      enter();
    }
    try { pub = await api('/api/public'); } catch (e) {}
    if (pub.announcement) { $('banner').textContent = pub.announcement; $('banner').hidden = false; }
    try { me = (await api('/api/me')).username; }
    catch (e) { if (e.status === 401) return; if (!entered) { me = ''; $('banner').textContent = 'You\u2019re offline and nothing is saved on this phone yet.'; $('banner').hidden = false; } }
    enter();
    loadChats(); loadLinks(); poll();
    vaultui.boot().then((r) => { if (r && r.restored) { loadLinks(); loadChatsSoon(); } });
  }
  boot();
})();
