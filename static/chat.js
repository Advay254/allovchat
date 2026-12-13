(function () {
  const $ = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
  const hm = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const CONTACT = /(\+?\d[\d\s().-]{7,}\d)|(^|\s)@[A-Za-z0-9_.]{3,}|[\w.+-]+@[\w-]+\.[\w.]+|(wa\.me|t\.me)\/\S+/i;
  const REASONS = [['spam', 'Spam or ads'], ['harassment', 'Harassment or abuse'], ['scam', 'Scam or asking for money'], ['explicit', 'Sexual or explicit content'], ['other', 'Something else']];
  const QUICK = 'https://www.wikipedia.org/'; // where the emergency exit sends a guest, so nothing about the chat stays on screen
  const left = (ms) => { const m = Math.floor(ms / 6e4), h = Math.floor(m / 60), d = Math.floor(h / 24); return d >= 2 ? d + ' days' : h >= 2 ? h + ' hours' : h >= 1 ? '1 hour' : Math.max(m, 1) + ' minutes'; };
  const te = new TextEncoder();

  window.api = async (path, body) => {
    const r = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    let j = {};
    try { j = await r.json(); } catch (e) {}
    if (!r.ok) { const er = new Error(j.error || 'Something went wrong'); er.status = r.status; throw er; }
    return j;
  };

  // side: 'o' (link owner) or 'v' (guest). base: '/api/t/ID', '/api/m/ID' (saved to an account) or '/api/l/SLUG'
  window.mountChat = function (root, base, side, onGone, onBack, opts) {
    if (window._es) window._es.close();
    clearInterval(window._exp);
    root.textContent = '';
    let st = null, key = null, keyState = 'present', tTimer = 0, lastTyped = 0, rev = null, online = false, typingOn = false, defDone = false, unseen = 0;
    const rich = !!(opts && opts.rich && window.ChatRich);
    let R = null, replying = null;
    const models = new Map(); // message id -> the message as shown, so menus can find it
    const pend = [], failed = [], viaLink = base.indexOf('/api/l/') === 0, saved = base.indexOf('/api/m/') === 0, other = side === 'o' ? 'v' : 'o';
    // Privacy mode works both ways: someone who hides their own activity doesn't see the other person's either.
    const quiet = () => !!(st && st.privacy);
    const FAIR = "You won't see their typing, read receipts or online status either.";

    const head = $('div', 'chat-head');
    if (onBack) { const b = $('button', 'icon-btn back'); b.innerHTML = ico('back', 24); b.setAttribute('aria-label', 'Back'); b.onclick = onBack; head.append(b); }
    let av = avatar('?', 40);
    const who = $('div', 'grow'), title = $('div', 'chat-title'), sub = $('div', 'chat-sub idle'); who.append(title, sub);
    const revealBtn = $('button', 'btn soft sm reveal-btn'); revealBtn.innerHTML = ico('user', 18) + '<span class="lbl">Reveal</span>'; revealBtn.hidden = true; revealBtn.setAttribute('aria-label', 'Contact reveal');
    const leaveBtn = $('button', 'btn leave'); leaveBtn.innerHTML = ico('exit', 18) + '<span class="lbl">Leave</span>'; leaveBtn.setAttribute('aria-label', 'Leave this chat now');
    const moreBtn = $('button', 'icon-btn'); moreBtn.innerHTML = ico('more'); moreBtn.setAttribute('aria-label', 'More options'); moreBtn.setAttribute('aria-haspopup', 'menu');
    head.append(av, who, revealBtn, leaveBtn, moreBtn);

    // One compact strip: encryption on the first line, time left (and privacy state) on the second.
    const note = $('div', 'e2e-note'); note.hidden = true;
    const nIc = $('span'), nTxt = $('div', 'grow'), n1 = $('div', 'n1'), n2 = $('div', 'n2'), nVer = $('button', 'linkbtn', 'Verify');
    nTxt.append(n1, n2); nVer.hidden = true; nVer.onclick = () => verifySheet(); note.append(nIc, nTxt, nVer);
    const expiry = $('div', 'expiry'), exIcon = $('span'), exTxt = $('span'); exIcon.innerHTML = ico('clock', 18); expiry.append(exIcon, exTxt); expiry.hidden = true; expiry.setAttribute('role', 'status');
    const conn = $('div', 'conn'); conn.hidden = true; conn.setAttribute('role', 'status');
    const msgs = $('div', 'msgs'), foot = $('div', 'chat-foot');
    msgs.setAttribute('role', 'log'); msgs.setAttribute('aria-live', 'polite'); msgs.setAttribute('aria-label', 'Messages');
    const typing = $('div', 'mrow them'), tb = $('div', 'm them typing'); tb.append($('i'), $('i'), $('i')); typing.append(tb); typing.hidden = true;
    const jumpWrap = $('div', 'jumpwrap'), jump = $('button', 'jump'), badge = $('span', 'badge');
    jump.type = 'button'; jump.hidden = true; jump.setAttribute('aria-label', 'Jump to the latest message'); jump.innerHTML = ico('back', 20); badge.hidden = true; jump.append(badge); jumpWrap.append(jump);
    const hint = $('div', 'hint'), hintBtn = $('button', 'linkbtn', 'Reveal now'); hint.hidden = true; hint.setAttribute('role', 'status');
    hint.append($('span', null, 'Looks like contact info. Want to reveal this properly?'), hintBtn);
    root.append(head, note, expiry, conn, msgs, foot);
    for (let i = 0; i < 3; i++) { const r = $('div', 'mrow ' + (i === 1 ? 'me' : 'them')), s = $('div', 'sk'); s.style.cssText = 'height:42px;border-radius:20px;width:' + (45 + i * 12) + '%'; r.append(s); msgs.append(r); }

    // ---- encryption helpers ----
    const setupKey = async () => {
      key = null;
      if (!st.e2e || !window.e2e.ok) return;
      const mine = side === 'o' ? e2e.K.get('link:' + st.link_id) : e2e.K.get('g:' + st.slug), theirs = side === 'o' ? st.gpub : st.lpub;
      if (mine && mine.priv && theirs) { try { key = await e2e.shared(mine.priv, theirs); } catch (e) { key = null; } }
      keyState = key ? 'present' : await whyMissing();
    };
    // present: the key is on this device. restorable: only in the account's key vault. missing: nowhere this account can reach.
    const keyRef = () => (side === 'o' ? ['link', st.link_id] : saved ? ['chat', Number(base.split('/')[3])] : null);
    const whyMissing = async () => {
      const r = keyRef();
      if (!r || !window.vault || !vault.ok) return 'missing';
      return vault.keyState(r[0], r[1], false);
    };
    const dec = async (body, s, ctx) => {
      if (!st.e2e) return body;
      if (!key) return '';
      try { return await e2e.open(key, body, s, ctx); } catch (e) { return "Couldn't decrypt this message. It may be damaged, or sent with a different key."; }
    };
    const timeLine = () => st ? 'Ends in ' + left(Math.max(new Date(st.expires_at) - Date.now(), 0)) : '';
    const dsText = (s) => (s >= 604800 ? '1 week' : s >= 86400 ? s / 86400 + (s === 86400 ? ' day' : ' days') : s >= 3600 ? s / 3600 + (s === 3600 ? ' hour' : ' hours') : Math.round(s / 60) + ' minutes');
    const paintNote2 = () => { n2.textContent = timeLine(); if (quiet()) n2.append($('span', 'pv', ' \u00b7 Privacy on (works both ways)')); if (st && st.disappear_secs) n2.append($('span', 'pv', ' \u00b7 Messages disappear after ' + dsText(st.disappear_secs))); };
    const renderNote = () => {
      const ok = !!(st.e2e && key);
      note.hidden = false; note.classList.toggle('ok', ok);
      nIc.innerHTML = ico(ok ? 'lock' : 'shield', 16);
      n1.textContent = '';
      if (ok) n1.append($('span', 'long', 'End-to-end encrypted. Only you and the other person can read this chat.'), $('span', 'short', 'End-to-end encrypted'));
      else if (st.e2e) n1.textContent = keyState === 'restorable' ? 'Locked here. Your key is saved in your account and can be restored.' : "Locked here. This chat's key isn't on this device.";
      else n1.textContent = "End-to-end encryption isn't active in this chat.";
      nVer.hidden = !ok;
      paintNote2();
    };
    const verifySheet = async () => {
      let code = '';
      try { code = await e2e.safety(st.lpub, st.gpub); } catch (e) { toast("Couldn't work out the code"); return; }
      sheet('Verify encryption', (box, close) => {
        const b = $('button', 'btn wide', 'Done'); b.onclick = close;
        box.append($('p', null, 'If this code matches on both screens, nobody is sitting in the middle of this chat.'), $('p', 'big', code), $('p', 'fine', 'Compare it somewhere other than this chat if you can, for example by voice. The code changes if either key changes.'), b);
      });
    };

    // ---- scrolling: stay at the bottom unless the reader has scrolled up ----
    const near = () => msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 160;
    const bottom = (smooth) => msgs.scrollTo({ top: msgs.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    const paintJump = () => { jump.hidden = near(); badge.hidden = !unseen; badge.textContent = unseen > 9 ? '9+' : String(unseen); };
    msgs.addEventListener('scroll', () => { if (near()) unseen = 0; paintJump(); }, { passive: true });
    jump.onclick = () => { unseen = 0; bottom(true); };

    const refresh = () => {
      if (!st) return;
      const ms = new Date(st.expires_at) - Date.now();
      if (ms <= 0) { onGone && onGone(); return; }
      const live = quiet() ? '' : typingOn ? 'typing\u2026' : online ? 'Online' : '';
      sub.textContent = live || (side === 'o' ? 'Anonymous guest' : 'Anonymous chat');
      sub.classList.toggle('idle', !live);
      paintNote2();
      msgs.querySelectorAll('[data-exp]').forEach((r) => { if (new Date(r.dataset.exp) <= Date.now()) { models.delete(r.dataset.id); r.remove(); } });
      if (ms <= 12 * 3600e3) { expiry.hidden = false; exTxt.textContent = 'This conversation will be deleted in ' + left(ms) + '. Wrap up, and share contact details now if you both want to.'; } else expiry.hidden = true;
    };
    // Reactions under a message, grouped by emoji. In the app, tapping one adds or removes your own.
    const reactsRow = (m) => {
      const r = $('div', 'reacts'), groups = new Map();
      m.reacts.forEach((x) => { if (x.e) { const g = groups.get(x.e) || { n: 0, mine: false }; g.n++; if (x.side === side) g.mine = true; groups.set(x.e, g); } });
      groups.forEach((g, e) => { const c = $('button', 'react' + (g.mine ? ' mine' : ''), e + (g.n > 1 ? ' ' + g.n : '')); c.type = 'button'; c.setAttribute('aria-label', 'Reaction ' + e + (g.mine ? ', yours' : '')); if (R) c.onclick = (ev) => { ev.stopPropagation(); R.react(m, e); }; r.append(c); });
      return r;
    };
    const lastRow = () => { const n = typing.previousElementSibling; return n && n.classList.contains('mrow') ? n : null; };
    const bubble = (m, animate) => {
      const mine = m.side === side, row = $('div', 'mrow ' + (mine ? 'me' : 'them')), b = $('div', 'm ' + (mine ? 'me' : 'them') + ' end');
      row.dataset.id = m.id; row.dataset.side = m.side;
      if (animate) row.classList.add('new');
      if (m.pend) b.classList.add('pend');
      models.set(String(m.id), m); if (m.expires_at) row.dataset.exp = m.expires_at;
      if (m.deleted) { b.classList.add('gone'); b.append($('span', null, 'This message was deleted')); }
      else {
        if (m.quote) { const q = $('div', 'quote'); q.append($('b', null, m.quote.side === side ? 'You' : 'Them'), $('span', null, String(m.quote.text || '').slice(0, 160))); b.append(q); }
        if (m.att) b.append(R ? R.attachment(m) : $('div', 'att-note', 'Attachment: ' + (m.att.name || m.att.kind || 'file') + '. Open it in the app.'));
        if (m.text) b.append($('span', null, m.text));
        if (m.reacts && m.reacts.some((x) => x.e)) b.append(reactsRow(m));
      }
      b.append($('small', 'meta', hm(m.ts) + (m.expires_at ? ' \u00b7 disappears in ' + left(Math.max(new Date(m.expires_at) - Date.now(), 0)) : '') + (mine ? (m.is_read && !quiet() ? ' \u00b7 Read' : m.pend ? ' \u00b7 Sending' : ' \u00b7 Sent') : '')));
      row.append(b);
      if (R && !m.deleted && !m.pend) R.bindMenu(row, m);
      const prev = lastRow();
      if (prev && prev.dataset.side === m.side) { prev.firstChild.classList.remove('end'); row.classList.add('follow'); }
      return row;
    };
    const add = (m, animate) => {
      const stick = near() || m.side === side;
      typing.hidden = true;
      const row = bubble(m, animate); msgs.insertBefore(row, typing);
      if (stick) bottom(animate); else { unseen++; paintJump(); }
      return row;
    };
    const act = async (path) => { try { await api(base + path, {}); load(); return true; } catch (e) { toast(e.message); return false; } };
    // Many incoming messages in a row cause one "mark as read" request, not one each.
    const markRead = debounce(() => api(base + '/state').catch(() => {}), 700);

    // ---- sending: a message that fails stays on screen with Retry, and retrying reuses its key so it is stored once ----
    const setMeta = (p, t) => { p.row.querySelector('.meta').textContent = hm(p.ts) + ' \u00b7 ' + t; };
    const drop = (p) => { let k = pend.indexOf(p); if (k > -1) pend.splice(k, 1); k = failed.indexOf(p); if (k > -1) failed.splice(k, 1); };
    const markFailed = (p) => {
      const b = p.row.firstChild; b.classList.remove('pend'); b.classList.add('failed'); setMeta(p, 'Not sent');
      if (!p.row.querySelector('.fail-actions')) {
        const a = $('div', 'fail-actions'), r = $('button', null, 'Retry'), d = $('button', null, 'Delete');
        r.type = 'button'; d.type = 'button';
        r.onclick = () => trySend(p); d.onclick = () => { p.row.remove(); drop(p); };
        a.append(r, d); b.append(a);
      }
      if (failed.indexOf(p) < 0) failed.push(p);
    };
    const trySend = async (p) => {
      const fa = p.row.querySelector('.fail-actions'); if (fa) fa.remove();
      const b = p.row.firstChild; b.classList.remove('failed'); b.classList.add('pend'); setMeta(p, 'Sending');
      if (pend.indexOf(p) < 0) pend.push(p);
      try { await api(base + '/send', Object.assign({ body: p.ct, cid: p.cid }, p.extra || {})); const k = failed.indexOf(p); if (k > -1) failed.splice(k, 1); }
      catch (er) { markFailed(p); toast(er.message); }
    };

    // The one way a message leaves: text, with a quoted reply and/or an attachment when given. Resolves to false if it couldn't be made.
    const sendMessage = async (text, o) => {
      o = o || {};
      const quote = o.quote !== undefined ? o.quote : replying;
      // The message gets its own key (cid) before it is sent. If the request is retried, the server stores it only once.
      const cid = e2e.rand(16), ts = new Date().toISOString();
      const q = quote && st.e2e ? { mid: quote.mid, text: String(quote.text || '').slice(0, 160), side: quote.side } : null;
      let ct = st.e2e ? ChatEnv.pack(text, q, o.att || null) : text;
      try { if (st.e2e) ct = await e2e.seal(key, ct, side); } catch (er) { toast("Couldn't encrypt that message"); return false; }
      const extra = {}; if (quote) extra.reply = quote.mid; if (o.att) extra.attach = o.att.id;
      const model = { id: 't' + cid, side, body: ct, text, ts, pend: true, quote: quote ? { mid: quote.mid, text: quote.text, side: quote.side } : null, att: o.att || null, reply_to: quote ? quote.mid : null, local: o.local || null };
      const row = add(model, true), p = { row, cid, ct, ts, extra, model };
      pend.push(p); setReply(null);
      try { await api(base + '/send', Object.assign({ body: ct, cid }, extra)); }
      catch (er) { markFailed(p); toast(er.message); }
      return true;
    };
    const replyBox = $('div', 'replybar'); replyBox.hidden = true;
    const setReply = (m) => {
      replying = m ? { mid: m.id, text: m.text || (m.att ? '[' + (m.att.kind === 'voice' ? 'voice note' : m.att.kind === 'image' ? 'photo' : 'file') + ']' : ''), side: m.side } : null;
      replyBox.textContent = ''; replyBox.hidden = !replying;
      if (replying) {
        const x = $('button', 'icon-btn', '\u00d7'); x.type = 'button'; x.setAttribute('aria-label', 'Cancel reply'); x.onclick = () => setReply(null);
        const t = $('div', 'grow'); t.append($('b', null, 'Replying to ' + (replying.side === side ? 'yourself' : 'them')), $('span', null, replying.text.slice(0, 120)));
        replyBox.append(t, x);
      }
    };
    const composer = () => {
      const f = $('form', 'composer'), i = $('textarea'), b = $('button', 'icon-btn send'), cnt = $('span', 'count');
      const lim = { mx: 0, words: [] };
      const fine = matchMedia('(hover:hover) and (pointer:fine)').matches; // Enter sends on a desktop keyboard; on a phone it starts a new line
      i.rows = 1; i.placeholder = 'Message'; i.autocomplete = 'off'; i.enterKeyHint = fine ? 'send' : 'enter'; i.setAttribute('aria-label', 'Message');
      b.type = 'submit'; b.disabled = true; b.setAttribute('aria-label', 'Send'); b.innerHTML = ico('send', 22);
      cnt.hidden = true; cnt.setAttribute('aria-hidden', 'true');
      (window._limits = window._limits || api('/api/limits').catch(() => ({}))).then((l) => { if (l && l.max_msg_len) { lim.mx = l.max_msg_len; i.maxLength = lim.mx; } if (l && l.blocked_words) lim.words = l.blocked_words; });
      const fit = () => { i.style.height = 'auto'; i.style.height = Math.min(i.scrollHeight, 140) + 'px'; };
      const blocked = (s) => { const t = s.toLowerCase(); return lim.words.some((w) => t.indexOf(w) > -1); };
      i.oninput = () => {
        fit();
        b.disabled = !i.value.trim();
        const rem = lim.mx ? lim.mx - i.value.length : 0;
        cnt.hidden = !(lim.mx && rem <= 100); cnt.textContent = rem;
        const c = CONTACT.test(i.value);
        if (hint.hidden === c) { hint.hidden = !c; if (c) haptic('select'); }
        if (!quiet() && Date.now() - lastTyped > 2000) { lastTyped = Date.now(); api(base + '/typing', {}).catch(() => {}); }
      };
      i.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && fine) { e.preventDefault(); if (i.value.trim()) f.requestSubmit(); } };
      f.onsubmit = async (e) => {
        e.preventDefault();
        const v = i.value.trim(); if (!v) return;
        if (blocked(v)) { shake(f); toast("That message can't be sent here. Please reword it."); return; }
        i.value = ''; fit(); b.disabled = true; cnt.hidden = true; hint.hidden = true; haptic('select');
        if (!(await sendMessage(v, {}))) { i.value = v; fit(); }
      };
      f.append(i, cnt, b);
      if (R) R.decorateComposer(f, i, b);
      if (fine) setTimeout(() => i.focus(), 0);
      return f;
    };

    // Shown instead of the messages when this device has no key for an encrypted chat, with what can be done about it.
    const keyPanel = () => {
      const p = $('div', 'keypanel'), ic = $('span', 'kp-ic'), btn = $('button', 'btn');
      ic.innerHTML = ico('lock', 28); p.setAttribute('role', 'status');
      p.append(ic, $('b', null, "Can't read this chat on this device"));
      if (keyState === 'restorable') {
        p.append($('p', null, "The messages are safe. The key for this chat is saved in your account's key vault, but this device doesn't have it yet."), btn);
        btn.textContent = 'Restore keys';
        btn.onclick = async () => {
          btn.setAttribute('aria-busy', 'true');
          const got = await vaultui.restore();
          btn.removeAttribute('aria-busy');
          await setupKey(); // even if nothing new arrived, the key may be here now
          if (key) await load();
          else if (!got) render();
        };
      } else if (viaLink) {
        p.append($('p', null, "This chat was started in another browser, or this browser's saved data was cleared. The messages are still encrypted and safe. Open your return link on the device where you started it."), $('p', null, 'Next time, create an account to keep a chat on every device.'));
      } else {
        p.append($('p', null, "No copy of this chat's key reached your account's key vault, so it can't be read here or on any other device. If the browser that made it still has it, sign in there once and the key backs up by itself."), $('p', null, saved ? 'New chats you save are backed up automatically.' : 'Chats on links made from now on are backed up automatically.'));
      }
      return p;
    };

    const render = () => {
      title.textContent = st.peer; online = !!st.online && !st.privacy;
      const na = avatar(st.peer, 40); head.replaceChild(na, av); av = na;
      renderNote();
      const keepBottom = !msgs.childElementCount || near(), keepTop = msgs.scrollTop; models.clear();
      msgs.textContent = ''; msgs.append(typing, jumpWrap); typing.hidden = true; pend.length = 0; unseen = 0;
      if (st.e2e && !key) msgs.insertBefore(keyPanel(), typing);
      else st.messages.forEach((m) => msgs.insertBefore(bubble(m, false), typing));
      failed.forEach((p) => { msgs.insertBefore(p.row, typing); pend.push(p); }); // unsent messages stay put across a refresh
      if (keepBottom) bottom(false); else msgs.scrollTop = keepTop;
      paintJump();
      revealBtn.hidden = st.status !== 'open';
      revealBtn.lastChild.textContent = st.reveal.done ? 'Contact' : 'Reveal';
      foot.textContent = ''; hint.hidden = true;
      if (st.status === 'open') foot.append(hint, replyBox, st.e2e && !key ? $('p', 'fine center', 'Sending is off until this chat\'s key is back on this device.') : composer());
      else if (st.status === 'pending' && side === 'o') {
        const bar = $('div', 'bar-note'), a = $('button', 'btn sm', 'Accept'), bl = $('button', 'btn soft sm', 'Block'), r = $('div', 'row');
        a.onclick = async () => { if (await act('/accept')) window.dispatchEvent(new Event('chat:accepted')); }; bl.onclick = blockSheet; r.append(bl, a);
        bar.append($('span', 'fine', 'New request'), r); foot.append(bar);
      } else {
        const w = $('div');
        w.append($('p', 'fine center', st.status === 'pending' ? 'Waiting for them to accept your message\u2026' : 'This chat is closed.'));
        if (st.status === 'pending' && st.auto) w.append($('p', 'fine center', 'Auto-reply: ' + st.auto));
        foot.append(w);
      }
      refresh();
    };

    const fillReveal = () => {
      if (!rev) return;
      const r = st.reveal, body = rev.body; body.textContent = '';
      if (r.done) {
        if (r.contact) {
          const cp = $('button', 'btn wide', 'Copy');
          cp.onclick = async () => { try { await navigator.clipboard.writeText(r.text); cp.textContent = 'Copied'; haptic('success'); pulse(cp); } catch (e) { toast("Couldn't copy that"); } };
          body.append($('p', 'fine', st.peer + ' shared:'), $('p', 'big mask-in', r.text), cp, $('p', 'fine', 'This disappears 24 hours after the reveal.'));
        } else body.append($('p', null, 'The reveal window has expired.'));
        return;
      }
      const l = $('label', 'field', 'What will you share?'), i = $('input');
      i.maxLength = 100; i.placeholder = 'WhatsApp number or @handle'; l.append(i);
      const ok = $('button', 'btn wide', r.you ? 'Update contact' : 'Reveal contact');
      ok.onclick = async () => {
        const v = i.value.trim();
        if (!v) { shake(l); return; }
        try {
          const ct = st.e2e ? await e2e.seal(key, v, side, 'c') : v;
          await api(base + '/reveal', { agree: true, contact: ct }); haptic('success'); await load();
        } catch (e) { shake(l); toast(e.message || "Couldn't send that"); }
      };
      body.append($('p', null, 'You both need to agree. Nothing is shared until ' + st.peer + ' agrees too.'),
        $('p', 'fine', 'You: ' + (r.you ? 'ready' : 'not yet') + ' \u00b7 ' + st.peer + ': ' + (r.they ? 'ready' : 'waiting')),
        l, $('p', 'warn', "We can't verify what anyone shares. Only reveal when you trust them."), ok);
      if (r.you) { const w = $('button', 'btn soft wide', 'Withdraw'); w.onclick = async () => { try { await api(base + '/reveal', { agree: false }); await load(); } catch (e) { toast(e.message); } }; body.append(w); }
    };
    const openReveal = () => {
      if (!st) return;
      if (st.e2e && !key) { toast("This chat's key isn't on this device"); return; }
      sheet('Contact reveal', (box) => { const body = $('div', 'rv-body'); box.append(body); rev = { body }; fillReveal(); }, { onClose: () => { rev = null; } });
    };
    revealBtn.onclick = openReveal; hintBtn.onclick = openReveal;

    // Emergency exit: no questions, no confirmation. The chat is deleted for both people.
    const leaveNow = async () => {
      haptic('warn');
      try { await api(base + '/leave', {}); } catch (e) {}
      if (viaLink) { if (st) e2e.K.del('g:' + st.slug); location.replace(QUICK); return; }
      onGone && onGone();
    };
    leaveBtn.onclick = leaveNow;

    // Called when privacy turns on, from the switch or from the saved default: hide everything we were showing about them.
    const goQuiet = () => {
      typingOn = false; typing.hidden = true; online = false;
      msgs.querySelectorAll('.mrow.me .meta').forEach((m) => { m.textContent = m.textContent.replace('Read', 'Sent'); });
      refresh();
    };
    const privacySheet = () => sheet('Privacy mode', (box, close) => {
      const row = $('div', 'row'), t = $('div', 'grow'); t.append($('b', null, 'Hide my activity'), $('div', 'fine', 'No typing indicator, read receipts or online status from you in this chat.'));
      const sw = switchEl(!!st.privacy, async (v) => {
        try {
          await api(base + '/privacy', { on: v }); st.privacy = v;
          if (v) { goQuiet(); toast('Privacy is on. ' + FAIR); }
          else { refresh(); load(); }
          return true;
        } catch (e) { toast(e.message); return false; }
      }, 'Privacy mode');
      row.append(t, sw);
      const fair = $('p', 'fair'); fair.innerHTML = ico('eyeoff', 18);
      fair.append($('span', null, "It works both ways, to keep things fair. While it's on, you also won't see their typing, read receipts or online status, even if they haven't turned privacy on."));
      const done = $('button', 'btn soft wide', 'Done'); done.onclick = close;
      box.append(row, fair, done);
    });
    const retentionSheet = () => sheet('Delete this chat sooner', (box, close) => {
      const ms = new Date(st.expires_at) - Date.now(), opts = [[1, 'In 1 hour'], [6, 'In 6 hours'], [24, 'In 24 hours'], [72, 'In 3 days']].filter(([h]) => h * 3600e3 < ms);
      if (!opts.length) { box.append($('p', null, 'This chat already ends in less than an hour.')); return; }
      box.append($('p', 'fine', 'Chats always end within 7 days. Either of you can end this one sooner, but nobody can extend it.'));
      const list = $('div', 'opts');
      opts.forEach(([h, t]) => { const b = $('button', 'btn soft wide', t); b.onclick = async () => { try { await api(base + '/retention', { hours: h }); haptic('success'); close(); toast('Okay. This chat will be deleted ' + t.toLowerCase() + '.'); load(); } catch (e) { toast(e.message); } }; list.append(b); });
      box.append(list);
    });
    const reportSheet = () => sheet('Report this chat', (box, close) => {
      let code = '';
      const cid = e2e.rand(16), note2 = $('textarea'), err = $('p', 'err', 'Pick a reason first'), list = $('div', 'opts'), ev = $('input');
      err.hidden = true; err.setAttribute('role', 'alert'); list.setAttribute('role', 'radiogroup'); list.setAttribute('aria-label', 'Reason');
      REASONS.forEach(([k, t]) => {
        const l = $('label', 'opt'), r = $('input'); r.type = 'radio'; r.name = 'reason'; r.value = k;
        r.onchange = () => { code = k; err.hidden = true; };
        l.append(r, $('span', null, t)); list.append(l);
      });
      note2.rows = 3; note2.maxLength = 300; note2.placeholder = 'Add details (optional)'; note2.setAttribute('aria-label', 'Details');
      const row = $('div', 'row'), ok = $('button', 'btn', 'Send report'), no = $('button', 'btn soft', 'Cancel');
      let evBox = null;
      if (st.e2e) { evBox = $('label', 'opt'); ev.type = 'checkbox'; ev.checked = true; evBox.append(ev, $('span', null, 'Attach the last 8 messages so our team can see what happened')); }
      ok.onclick = async () => {
        if (!code) { err.hidden = false; shake(list); return; }
        const evidence = st.e2e && ev.checked ? st.messages.slice(-8).map((m) => (m.side === side ? 'You' : 'Them') + ': ' + m.text).join('\n') : '';
        try { await api(base + '/report', { code, note: note2.value, evidence, cid }); haptic('success'); close(); toast('Thanks. Our team will take a look.'); }
        catch (e) { err.textContent = e.message; err.hidden = false; }
      };
      no.onclick = close; row.append(no, ok);
      box.append($('p', 'fine', st.e2e ? 'Reports go to our team. This chat is end-to-end encrypted, so we can only see what you choose to attach.' : 'Reports go to our team. We only see this chat because you reported it.'), list, note2);
      if (evBox) box.append(evBox);
      box.append(err, row);
    });
    // Guests on a chat link turn alerts on per chat. People who saved the chat to an account use the switch in Settings.
    const notifySheet = () => sheet('Notifications', (box, close) => {
      const scope = { kind: 'thread', slug: st.slug }, row = $('div', 'row'), t = $('div', 'grow'), msg = $('p', 'fine');
      t.append($('b', null, 'Alert me about this chat'), $('div', 'fine', 'A short alert when they accept or reply, even if this tab is closed. It never shows names or message text.'));
      push.status(scope).then((s) => {
        if (s === 'unsupported') msg.textContent = "This browser can't show notifications.";
        else if (s === 'install') msg.textContent = 'On iPhone and iPad, add this page to your Home Screen first, then open it from there.';
        else if (s === 'blocked') msg.textContent = 'Notifications are blocked for this site in your browser settings.';
        else row.append(switchEl(s === 'on', async (v) => { try { if (v) { await push.enable(scope); toast('Notifications are on'); } else await push.disable(scope); return true; } catch (e) { toast(e.message); return false; } }, 'Alert me about this chat'));
      });
      const done = $('button', 'btn soft wide', 'Done'); done.onclick = close;
      row.prepend(t); box.append(row, msg, done);
    });
    const blockSheet = () => confirmSheet('Block this guest?', "They won't be able to start new chats on any of your links.", 'Block', () => act('/block'));
    moreBtn.onclick = () => popover(moreBtn, (pop, close) => {
      menuItem(pop, close, 'flag', 'Report', reportSheet);
      menuItem(pop, close, 'eyeoff', quiet() ? 'Privacy mode: on' : 'Privacy mode', privacySheet);
      menuItem(pop, close, 'clock', 'Delete sooner', retentionSheet);
      if (st && st.e2e && key) menuItem(pop, close, 'shield', 'Verify encryption', verifySheet);
      if (viaLink && window.push && push.supported()) menuItem(pop, close, 'bell', 'Notifications', notifySheet);
      if (R) { menuItem(pop, close, 'clock', 'Disappearing messages', () => R.disappearSheet()); menuItem(pop, close, 'share', 'Export chat', () => R.exportChat()); }
      if (side === 'o' && st && st.status !== 'blocked') menuItem(pop, close, 'block', 'Block guest', blockSheet);
      if (viaLink && st && st.resume) menuItem(pop, close, 'link', 'Copy return link', async () => {
        const ent = e2e.K.get('g:' + st.slug), frag = ent ? '#k=' + e2e.b64(te.encode(JSON.stringify(ent))) : '';
        try { await navigator.clipboard.writeText(location.origin + st.resume + frag); toast('Return link copied. It holds your key, so keep it private.'); } catch (e) { toast("Couldn't copy that"); }
      });
      if (saved) menuItem(pop, close, 'user', 'Remove from my account', async () => { try { await api(base + '/unclaim', {}); onGone && onGone(); } catch (e) { toast(e.message); } });
    });

    // Opens one message from the server: its text (and any quoted reply or attachment in it), and its reactions.
    const decorateMsg = async (m) => {
      m.text = m.deleted ? '' : await dec(m.body, m.side);
      const u = ChatEnv.unpack(m.text); m.text = u.text; m.quote = u.quote; m.att = u.att;
      m.reacts = await Promise.all((m.reactions || []).map(async (r) => { let e = r.body; if (st.e2e) { e = await dec(r.body, r.side, 'r'); if (String(e).length > 16) e = ''; } return { side: r.side, e }; }));
    };
    const load = async () => {
      try {
        const was = st ? st.reveal.done : null;
        const s = await api(base + '/state');
        const firstLoad = !st; st = s;
        if (firstLoad || (st.e2e && !key)) await setupKey();
        await Promise.all(st.messages.map((m) => decorateMsg(m)));
        st.messages.forEach((m) => { if (!m.quote && m.reply_to) { const o = st.messages.find((x) => x.id === m.reply_to); if (o) m.quote = { mid: o.id, text: o.text || '', side: o.side }; } });
        st.reveal.text = st.reveal.contact ? await dec(st.reveal.contact, other, 'c') : '';
        render();
        if (was === false && st.reveal.done) haptic('success');
        if (rev) fillReveal();
        if (!defDone) {
          defDone = true;
          if (localStorage.getItem('privacy') === '1' && !st.privacy) {
            api(base + '/privacy', { on: true }).then(() => { st.privacy = true; goQuiet(); toast('Privacy mode is on by default. ' + FAIR); }).catch(() => {});
          }
        }
      } catch (e) { if (e.status === 404) onGone && onGone(); }
    };
    // Everything the rich conversation features need from this screen. Only the Android app asks for them; the website gets none of it.
    R = rich ? window.ChatRich.create({ base, side, root, msgs, foot, getKey: () => key, getSt: () => st, models, send: sendMessage, reload: () => load(), setReply, getReply: () => replying,
      seal: (t, c) => e2e.seal(key, t, side, c), el: $, saved, viaLink, onTop: () => bottom(false) }) : null;
    window._exp = setInterval(refresh, 10000);

    const es = new EventSource(base + '/stream'); window._es = es;
    es.onopen = () => { conn.hidden = true; load(); };
    es.onerror = () => { conn.hidden = false; conn.textContent = navigator.onLine ? 'Reconnecting\u2026' : "You're offline. We'll reconnect when you're back."; };
    es.onmessage = async (ev) => {
      const d = JSON.parse(ev.data);
      if (d.t === 'msg') {
        if (st && st.e2e && !key) return; // the panel explains why; the messages are still there once the key is restored
        if (d.side === side) {
          const k = d.cid ? pend.findIndex((p) => p.cid === d.cid) : -1;
          if (k > -1) { const p = pend[k]; drop(p); if (p.model) { models.delete(String(p.model.id)); p.model.id = d.id; p.model.pend = false; if (d.expires_at) { p.model.expires_at = d.expires_at; p.row.dataset.exp = d.expires_at; } models.set(String(d.id), p.model); if (R) R.bindMenu(p.row, p.model); } p.row.dataset.id = d.id; p.row.firstChild.classList.remove('pend', 'failed'); const fa = p.row.querySelector('.fail-actions'); if (fa) fa.remove(); setMeta(p, 'Sent'); return; }
        }
        if (msgs.querySelector('[data-id="' + d.id + '"]')) return;
        const nm = { id: d.id, side: d.side, body: d.body, ts: d.ts, reply_to: d.reply_to || null, attach: d.attach || null, expires_at: d.expires_at || null, reactions: [] };
        await decorateMsg(nm);
        if (!nm.quote && nm.reply_to) { const o = [...models.values()].find((x) => String(x.id) === String(nm.reply_to)); if (o) nm.quote = { mid: o.id, text: o.text || '', side: o.side }; }
        add(nm, true);
        if (d.side !== side) {
          haptic('select'); markRead();
        }
      } else if (d.t === 'typing' && d.side !== side) {
        if (quiet()) return;
        typingOn = true; typing.hidden = false; if (near()) bottom(true); refresh();
        clearTimeout(tTimer); tTimer = setTimeout(() => { typingOn = false; typing.hidden = true; refresh(); }, 3000);
      } else if (d.t === 'presence' && d.side !== side) {
        if (quiet()) return;
        online = d.on; refresh();
      } else if (d.t === 'read' && d.s !== side) {
        if (quiet()) return;
        msgs.querySelectorAll('.mrow.me .meta').forEach((m) => { m.textContent = m.textContent.replace('Sent', 'Read'); });
      } else if (d.t === 'reveal' || d.t === 'status' || d.t === 'retention' || d.t === 'react' || d.t === 'del' || d.t === 'disappear') load();
      else if (d.t === 'gone') onGone && onGone();
    };
  };
})();
