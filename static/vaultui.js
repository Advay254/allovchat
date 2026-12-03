// Screens for the key vault (static/vault.js holds the logic). Uses the same sheets and toasts as the rest of the web interface.
(function () {
  const el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
  const V = () => window.vault;
  const say = (e) => (e && e.message) || 'Something went wrong. Please try again.';
  const busy = (b, on) => (on ? b.setAttribute('aria-busy', 'true') : b.removeAttribute('aria-busy'));
  const form = () => { const f = el('form'); f.style.cssText = 'display:flex;flex-direction:column;gap:12px'; return f; };
  const field = (f, label, attrs) => { const l = el('label', 'field', label), i = el('input'); Object.assign(i, attrs || {}); l.append(i); f.append(l); return i; };
  const errP = () => { const p = el('p', 'err'); p.hidden = true; p.setAttribute('role', 'alert'); return p; };

  // Used on the Android sign-in screen, which is not served by the server and so has to say where the server is.
  function useServer(url, token) {
    V().setTransport(async (path, body) => {
      const h = { 'Content-Type': 'application/json' };
      if (token) h.Authorization = 'Bearer ' + token;
      const r = await fetch(url + path, body === undefined ? { headers: h } : { method: 'POST', headers: h, body: JSON.stringify(body) });
      let j = {}; try { j = await r.json(); } catch (e) {}
      if (!r.ok) { const er = new Error(j.error || 'Something went wrong'); er.status = r.status; throw er; }
      return j;
    });
  }

  // ---- the recovery code ----
  // Resolves to true if the person confirmed they saved it. With opts.review there is nothing to confirm.
  function showCode(code, opts) {
    opts = opts || {};
    return new Promise((done) => {
      let saved = !!opts.review;
      sheet(opts.title || 'Save your recovery code', (box, close) => {
        box.append(el('p', null, opts.intro || "Your chat keys are backed up to your account, sealed so only you can open them. If you forget your password, this code is the only way back in. We can't see it and we can't reset it for you."));
        const c = el('div', 'rc-code'), g = code.split('-');
        c.setAttribute('role', 'group'); c.setAttribute('aria-label', 'Recovery code');
        [g.slice(0, 4), g.slice(4)].forEach((line) => { const d = el('div'); line.forEach((x) => d.append(el('span', null, x))); c.append(d); });
        const row = el('div', 'row'), cp = el('button', 'btn soft', 'Copy code');
        cp.type = 'button';
        cp.onclick = async () => { try { await navigator.clipboard.writeText(code); cp.textContent = 'Copied'; haptic('success'); } catch (e) { toast("Couldn't copy that. Write it down instead."); } };
        row.append(cp);
        if (navigator.share) { const sh = el('button', 'btn soft', 'Save or share'); sh.type = 'button'; sh.onclick = () => navigator.share({ text: 'allovchat recovery code: ' + code }).catch(() => {}); row.append(sh); }
        box.append(c, row);
        const go = el('button', 'btn wide', opts.review ? 'Done' : 'Continue');
        if (!opts.review) {
          const l = el('label', 'opt'), cb = el('input'); cb.type = 'checkbox';
          l.append(cb, el('span', null, "I've saved this code somewhere safe, not only in this app"));
          go.disabled = true; cb.onchange = () => { go.disabled = !cb.checked; };
          box.append(l);
        }
        go.onclick = () => { saved = true; close(); };
        box.append(go, el('p', 'fine', 'Anyone who has this code and your username can take over your chats, so keep it private.'));
      }, { onClose: () => {
        if (saved && !opts.review) V().confirmCode();
        else if (!saved) toast('You can see this code again in Settings.');
        done(saved);
      } });
    });
  }

  // ---- unlocking ----
  async function mismatchSheet() {
    return new Promise((done) => sheet('Your chat keys are locked', (box, close) => {
      const row = el('div', 'row'), rc = el('button', 'btn', 'Use recovery code'), no = el('button', 'btn soft', 'Not now');
      rc.onclick = () => { close(); recoverSheet({ onDone: () => location.reload() }); }; no.onclick = close; row.append(no, rc);
      box.append(el('p', null, "That password is right for your account, but it can't open your key vault. This happens when the password was changed somewhere that didn't update the vault."), el('p', 'fine', 'Your recovery code can get you back in. Until then, chats whose keys are not on this device stay locked.'), row);
    }, { onClose: () => done() }));
  }
  // Runs right after sign-in or sign-up with the password the person just typed. It never blocks signing in.
  // With opts.defer (the Android sign-in screen) nothing is shown here: the app shows an unconfirmed recovery code, or asks to
  // unlock, as soon as it opens, so signing in is never held up by a sheet.
  async function afterAuth(password, opts) {
    const v = V(); if (!v || !v.ok) return;
    const defer = !!(opts && opts.defer);
    let r;
    try { r = await v.onLogin(password); } catch (e) { if (!defer) toast("Couldn't set up key backup. We'll try again next time you sign in."); return; }
    if (r.state === 'created') { if (!defer) await showCode(r.code, { first: true }); }
    else if (r.state === 'mismatch') { if (!defer) await mismatchSheet(); }
    try { await v.syncKeys(); } catch (e) {}
  }
  // Makes sure this device can use the vault, asking for the password if needed. Resolves true when it can.
  // It only unlocks. Callers bring keys across with syncKeys() when they need them.
  async function ensure() {
    const v = V(); if (!v || !v.ok) return false;
    let st; try { st = await v.state(); } catch (e) { toast("Couldn't reach your key vault. Check your connection."); return false; }
    if (st === 'ready') return true;
    if (st === 'none' && window.AndroidApp) { toast('Sign out and sign in again to turn on key backup.'); return false; }
    return new Promise((done) => {
      let res = false;
      sheet(st === 'none' ? 'Turn on key backup' : 'Unlock your chat keys', (box, close) => {
        const f = form(), pw = field(f, 'Your password', { type: 'password', autocomplete: 'current-password', required: true }), err = errP(), ok = el('button', 'btn wide', st === 'none' ? 'Turn on' : 'Unlock');
        ok.type = 'submit';
        f.onsubmit = async (e) => {
          e.preventDefault(); err.hidden = true; busy(ok, true);
          try {
            if (st === 'none') { const me = await api('/api/me'); await api('/api/login', { username: me.username, password: pw.value }); } // checks the password before it seals anything
            const r = await v.onLogin(pw.value);
            if (r.state === 'mismatch') {
              err.textContent = "That password can't open your key vault. If you changed it somewhere else, your recovery code gets you back in."; err.hidden = false; busy(ok, false); shake(f);
              if (!f.querySelector('.rc-link')) { const rl = el('button', 'linkbtn rc-link', 'Use recovery code'); rl.type = 'button'; rl.onclick = () => { close(); recoverSheet({ onDone: () => location.reload() }); }; f.append(rl); }
              return;
            }
            res = true; close();
            if (r.state === 'created') await showCode(r.code, { first: true });
          } catch (er) { busy(ok, false); err.textContent = say(er); err.hidden = false; shake(f); }
        };
        f.append(err, ok);
        box.append(el('p', null, st === 'none' ? 'Back up your chat keys to your account so you can read your chats on any device. Enter your password to start.' : 'Your chat keys are saved in your account, but this device needs your password to open them.'), f);
      }, { onClose: () => done(res) });
    });
  }
  // The "Restore keys" action: unlock if needed, then bring the vault's keys onto this device. True if something came back.
  async function restore() {
    if (!(await ensure())) return false;
    try {
      const r = await V().syncKeys();
      if (r.restored) { toast(r.restored === 1 ? 'Key restored' : r.restored + ' keys restored'); haptic('success'); return true; }
      toast("No saved key was found for this chat.");
    } catch (e) { toast(say(e)); }
    return false;
  }
  // After sign-in on a device that is already signed in: bring keys level, show an unconfirmed recovery code, or offer to unlock.
  async function boot() {
    const v = V(); if (!v || !v.ok) return {};
    let st; try { st = await v.state(); } catch (e) { return {}; }
    if (st === 'ready') {
      let r = {}; try { r = await v.syncKeys(); } catch (e) {}
      const code = !sessionStorage.getItem('rcshown') && await v.pendingCode();
      if (code) { sessionStorage.setItem('rcshown', '1'); await showCode(code, { first: true }); }
      return r;
    }
    if (sessionStorage.getItem('unlockasked')) return {};
    sessionStorage.setItem('unlockasked', '1');
    return (await ensure()) ? await v.syncKeys().catch(() => ({})) : {};
  }

  // ---- forgot the password: recovery code (works signed out) ----
  function recoverSheet(opts) {
    opts = opts || {};
    sheet('Use your recovery code', (box, close) => {
      const f = form(), u = field(f, 'Username', { autocomplete: 'username', autocapitalize: 'none', required: true });
      const c = field(f, 'Recovery code', { autocomplete: 'off', autocapitalize: 'characters', spellcheck: false, required: true, placeholder: 'XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX' });
      const p = field(f, 'New password (at least 8 characters)', { type: 'password', autocomplete: 'new-password', required: true, minLength: 8 });
      u.value = opts.username || ''; const err = errP(), ok = el('button', 'btn wide', 'Reset password'); ok.type = 'submit';
      f.onsubmit = async (e) => {
        e.preventDefault(); err.hidden = true; busy(ok, true);
        try {
          const code = await V().recover(u.value.trim().toLowerCase(), c.value, p.value);
          close(); haptic('success');
          await showCode(code, { first: true, title: 'Your new recovery code', intro: 'Your password is changed and your chats are still yours. The old recovery code no longer works, so save this new one now.' });
          toast('Password changed. Sign in with your new password.');
          if (opts.onDone) opts.onDone();
        } catch (er) { busy(ok, false); err.textContent = say(er); err.hidden = false; shake(f); }
      };
      f.append(err, ok);
      box.append(el('p', null, "Enter the recovery code you saved when you made your account, and choose a new password. Your chats and keys come with you. Every device is signed out."), f);
    });
  }

  // ---- settings ----
  function changePasswordSheet() {
    sheet('Change password', (box, close) => {
      const f = form(), cur = field(f, 'Current password', { type: 'password', autocomplete: 'current-password', required: true });
      const n = field(f, 'New password (at least 8 characters)', { type: 'password', autocomplete: 'new-password', required: true, minLength: 8 });
      const n2 = field(f, 'New password again', { type: 'password', autocomplete: 'new-password', required: true });
      const err = errP(), ok = el('button', 'btn wide', 'Change password'); ok.type = 'submit';
      f.onsubmit = async (e) => {
        e.preventDefault(); err.hidden = true;
        if (n.value !== n2.value) { err.textContent = "The new passwords don't match."; err.hidden = false; shake(f); return; }
        busy(ok, true);
        try { await V().changePassword(cur.value, n.value); haptic('success'); close(); toast('Password changed. Your other devices were signed out.'); }
        catch (er) { busy(ok, false); err.textContent = say(er); err.hidden = false; shake(f); }
      };
      f.append(err, ok);
      box.append(el('p', 'fine', 'Your chats stay readable. Only the lock on your key vault changes. Every other device is signed out.'), f);
    });
  }
  function viewCodeSheet() {
    sheet('Show recovery code', (box, close) => {
      const f = form(), pw = field(f, 'Your password', { type: 'password', autocomplete: 'current-password', required: true }), err = errP(), ok = el('button', 'btn wide', 'Show code'); ok.type = 'submit';
      f.onsubmit = async (e) => {
        e.preventDefault(); err.hidden = true; busy(ok, true);
        try { const code = await V().revealCode(pw.value); close(); showCode(code, { review: true, title: 'Your recovery code', intro: 'This is the code that gets you back into your chats if you forget your password.' }); }
        catch (er) { busy(ok, false); err.textContent = say(er); err.hidden = false; shake(f); }
      };
      f.append(err, ok);
      box.append(el('p', 'fine', 'Enter your password to see your recovery code again.'), f);
    });
  }

  window.vaultui = { useServer, showCode, afterAuth, ensure, restore, boot, recoverSheet, changePasswordSheet, viewCodeSheet, mismatchSheet };
})();
