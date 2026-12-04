// Permissions screen and Settings section for the Android app. Does nothing in a browser, and does nothing on an older
// build of the app that doesn't offer the permission calls.
(function () {
  const A = window.AndroidApp;
  const ok = !!(A && typeof A.permissions === 'function' && typeof A.grantPermission === 'function');
  const el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
  const read = () => { try { return JSON.parse(A.permissions()); } catch (e) { return null; } };
  const WHAT = {
    notifications: ['Notifications', 'Tells you about new requests and messages. Alerts never show names or message text.'],
    battery: ['Run in the background', 'Phones stop apps to save battery. Allowing this keeps the connection alive while your phone sleeps.']
  };
  const WORD = { granted: 'Allowed', denied: 'Not allowed', blocked: 'Blocked' };
  const ORDER = ['notifications', 'battery'];

  // One line per permission: what it does, whether it is on, and a Grant button when it isn't.
  // For a blocked permission the button opens the phone's settings, because Android won't show a prompt any more.
  function line(which, state) {
    const [name, why] = WHAT[which];
    const sub = state === 'granted' ? why : state === 'blocked' ? why + " It's blocked, so Grant opens your phone's settings for allovchat." : why;
    const b = state === 'granted' ? null : el('button', 'btn soft sm', 'Grant');
    if (b) { b.type = 'button'; b.setAttribute('aria-label', 'Grant ' + name); b.onclick = () => A.grantPermission(which); }
    return { name, sub, status: WORD[state] || state, button: b };
  }

  // Settings: "Stay connected" and the permission list. `row` is the Settings screen's own row builder.
  function settings(row) {
    if (!ok) return;
    const p = read(); if (!p) return;
    row('Stay connected', 'Keeps a quiet connection to your server open so alerts arrive when the app is closed. The notification shows Connected, Reconnecting or Offline.',
      switchEl(A.notificationsOn(), async (v) => { if (v) A.enableNotifications(); else A.disableNotifications(); return true; }, 'Stay connected'));
    ORDER.forEach((k) => {
      const l = line(k, p[k]);
      const r = row(l.name, null, l.button);
      const m = r.querySelector('.grow');
      const st = el('span', 'perm-state ' + p[k], l.status); st.setAttribute('role', 'status');
      m.querySelector('b').append(st);
      m.append(el('div', 'fine', l.sub));
    });
  }

  // Shown once, the first time the app opens after signing in, and skipped if there is nothing left to allow.
  function firstRun() {
    return new Promise((done) => {
      if (!ok || localStorage.getItem('perms_seen')) return done();
      let p = read();
      if (!p || ORDER.every((k) => p[k] === 'granted')) { localStorage.setItem('perms_seen', '1'); return done(); }
      const scr = el('div', 'permscreen'); scr.setAttribute('role', 'dialog'); scr.setAttribute('aria-modal', 'true'); scr.setAttribute('aria-labelledby', 'perm-h');
      const h = el('h1', 'ui-h', 'Two things before you start'); h.id = 'perm-h';
      const intro = el('p', null, 'allovchat works without these, but alerts are far less reliable. You can change both later in Settings.');
      const list = el('div', 'group');
      const go = el('button', 'btn wide', 'Continue');
      const paint = () => {
        p = read() || p; list.textContent = '';
        ORDER.forEach((k) => {
          const l = line(k, p[k]), r = el('div', 'row-item static'), m = el('div', 'grow'), b = el('b', null, l.name);
          if (p[k] === 'granted') { const s = el('span', 'perm-state granted', l.status); s.setAttribute('role', 'status'); b.append(s); }
          m.append(b, el('div', 'fine', l.sub)); r.append(m); if (l.button) r.append(l.button); list.append(r);
        });
        go.textContent = ORDER.every((k) => p[k] === 'granted') ? 'Done' : 'Skip for now';
      };
      const finish = () => { localStorage.setItem('perms_seen', '1'); window.removeEventListener('allov:perms', paint); scr.remove(); done(); };
      go.onclick = finish;
      scr.append(h, intro, list, go); document.body.append(scr); paint();
      window.addEventListener('allov:perms', paint);
    });
  }

  // Coming back from the phone's settings or a prompt: refresh the Settings screen if it is the one showing.
  window.addEventListener('allov:perms', () => { if (ok && typeof tab !== 'undefined' && tab === 'settings' && typeof window.loadSettings === 'function') window.loadSettings(); });

  window.perms = { ok, settings, firstRun };
})();
