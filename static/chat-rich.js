// The Android app's richer conversation: replying, reactions, deleting for everyone, disappearing messages, photos, files, voice
// notes and exporting a chat. chat.js asks for this through ChatRich.create(); the website never loads it. Everything that leaves the
// phone is encrypted with the chat's own key first, so the server only ever holds ciphertext.
(function () {
  const A = window.AndroidApp;
  const el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
  const EMOJI = ['\uD83D\uDC4D', '\u2764\uFE0F', '\uD83D\uDE02', '\uD83D\uDE2E', '\uD83D\uDE22', '\uD83D\uDE4F'];
  const SVG = (d) => '<svg class="i" viewBox="0 0 24 24" aria-hidden="true">' + d + '</svg>';
  const ICON = {
    clip: SVG('<path d="M20 11.5l-8 8a5 5 0 0 1-7-7l8.5-8.5a3.5 3.5 0 0 1 5 5L10 17.5a2 2 0 0 1-3-3L14.5 7"/>'),
    mic: SVG('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>'),
    play: SVG('<path d="M8 5l11 7-11 7z"/>'), pause: SVG('<path d="M8 5v14M16 5v14"/>'),
    file: SVG('<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/>'), send: SVG('<path d="M4 12l16-8-6 16-3-7z"/>')
  };
  const toB64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  const fromB64 = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
  const size = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
  const dur = (s) => Math.floor(s / 60) + ':' + String(Math.round(s % 60)).padStart(2, '0');
  // Attachment bytes are sealed with the chat key: a fresh 12 byte IV, then the AES-GCM ciphertext.
  async function seal(key, bytes) {
    const iv = crypto.getRandomValues(new Uint8Array(12)), ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes));
    const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12); return out;
  }
  const open = async (key, buf) => new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.subarray(0, 12) }, key, buf.subarray(12)));
  let cfgP = null;
  const config = () => cfgP || (cfgP = api('/api/attach/config').catch(() => ({ enabled: false })));
  const cache = new Map(); // attachment id -> Promise<Blob>, so each file is downloaded and opened once

  // A photo is shrunk before it is sent: phones take pictures far bigger than a chat needs.
  async function prepImage(file) {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 400 * 1024) return file;
    try {
      const bmp = await createImageBitmap(file), k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height)), c = document.createElement('canvas');
      c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k); c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      const out = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.82));
      return out && out.size < file.size ? new File([out], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }) : file;
    } catch (e) { return file; }
  }

  window.ChatRich = {
    create(ctx) {
      const key = () => ctx.getKey(), st = () => ctx.getSt();
      const blobOf = (m) => {
        if (m.local) return Promise.resolve(m.local);
        const a = m.att; if (cache.has(a.id)) return cache.get(a.id);
        const p = (async () => {
          const r = await fetch(ctx.base + '/attach/' + a.id);
          if (!r.ok) throw new Error('Could not download that');
          return new Blob([await open(key(), new Uint8Array(await r.arrayBuffer()))], { type: a.type || 'application/octet-stream' });
        })();
        p.catch(() => cache.delete(a.id)); cache.set(a.id, p); return p;
      };
      const saveBlob = async (m) => {
        const blob = await blobOf(m), name = m.att.name || 'file';
        if (A && typeof A.saveFile === 'function') { A.saveFile(name, blob.type, toB64(new Uint8Array(await blob.arrayBuffer()))); return; }
        const a = el('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
      };

      // ---- how an attachment looks inside its message ----
      function attachment(m) {
        const a = m.att, box = el('div', 'att ' + (a.kind || 'file'));
        if (a.kind === 'image') {
          const ph = el('button', 'att-img', 'Photo \u00b7 ' + size(a.size || 0)); ph.type = 'button'; box.append(ph);
          blobOf(m).then((b) => {
            const img = new Image(); img.alt = a.name || 'Photo'; img.src = URL.createObjectURL(b); ph.textContent = ''; ph.append(img);
            ph.onclick = (e) => { e.stopPropagation(); sheetFor('Photo', (bx) => { const big = new Image(); big.src = img.src; big.alt = img.alt; big.style.cssText = 'width:100%;border-radius:12px'; const sv = el('button', 'btn soft wide', 'Save photo'); sv.onclick = () => saveBlob(m); bx.append(big, sv); }); };
          }).catch(() => { ph.textContent = 'Photo could not be loaded. Tap to retry.'; ph.onclick = () => { box.replaceWith(attachment(m)); }; });
        } else if (a.kind === 'voice') {
          const b = el('button', 'att-play'); b.type = 'button'; b.setAttribute('aria-label', 'Play voice note'); b.innerHTML = ICON.play;
          const t = el('span', null, 'Voice note \u00b7 ' + dur(a.dur || 0)); let audio = null;
          b.onclick = async (e) => {
            e.stopPropagation();
            try {
              if (!audio) { audio = new Audio(URL.createObjectURL(await blobOf(m))); audio.onended = () => { b.innerHTML = ICON.play; }; }
              if (audio.paused) { await audio.play(); b.innerHTML = ICON.pause; } else { audio.pause(); b.innerHTML = ICON.play; }
            } catch (er) { toast('Could not play that'); }
          };
          box.append(b, t);
        } else {
          const b = el('button', 'att-file'); b.type = 'button'; b.innerHTML = ICON.file;
          const t = el('span'); t.append(el('b', null, a.name || 'File'), el('small', null, size(a.size || 0) + ' \u00b7 Tap to save')); b.append(t);
          b.onclick = async (e) => { e.stopPropagation(); try { await saveBlob(m); } catch (er) { toast(er.message); } };
          box.append(b);
        }
        return box;
      }
      const sheetFor = (title, build) => sheet(title, (bx, close) => build(bx, close));

      // ---- the message menu: reactions and actions ----
      function menu(m) {
        if (!m || m.deleted || String(m.id).startsWith('t')) return;
        const mine = m.side === ctx.side, my = (m.reacts || []).find((r) => r.side === ctx.side);
        haptic('select');
        sheet('Message', (box, close) => {
          const row = el('div', 'emoji-row');
          EMOJI.forEach((e) => { const b = el('button', my && my.e === e ? 'sel' : '', e); b.type = 'button'; b.setAttribute('aria-label', 'React ' + e); b.onclick = () => { close(); react(m, e); }; row.append(b); });
          const list = el('div', 'opts');
          const add = (label, fn, danger) => { const b = el('button', 'btn soft wide' + (danger ? ' leave' : ''), label); b.type = 'button'; b.onclick = () => { close(); fn(); }; list.append(b); };
          add('Reply', () => { ctx.setReply(m); const t = ctx.foot.querySelector('textarea'); if (t) t.focus(); });
          if (m.text) add('Copy text', async () => { try { await navigator.clipboard.writeText(m.text); toast('Copied'); } catch (e) { toast('Couldn\u2019t copy that'); } });
          if (mine) add('Delete for everyone', () => confirmSheet('Delete this message?', 'It disappears for both of you. Nobody can bring it back.', 'Delete for everyone', async () => { try { await api(ctx.base + '/unsend', { mid: m.id }); ctx.reload(); } catch (e) { toast(e.message); } }), true);
          box.append(row, list);
        });
      }
      async function react(m, e) {
        const my = (m.reacts || []).find((r) => r.side === ctx.side), remove = my && my.e === e;
        try {
          const body = remove ? '' : st().e2e ? await ctx.seal(e, 'r') : e;
          await api(ctx.base + '/react', { mid: m.id, body }); ctx.reload();
        } catch (er) { toast(er.message); }
      }
      function bindMenu(row, m) {
        let timer = 0, fired = false;
        const down = () => { fired = false; timer = setTimeout(() => { fired = true; menu(ctx.models.get(row.dataset.id) || m); }, 450); };
        const up = () => clearTimeout(timer);
        row.addEventListener('touchstart', down, { passive: true }); row.addEventListener('touchend', up); row.addEventListener('touchmove', up, { passive: true }); row.addEventListener('touchcancel', up);
        row.addEventListener('contextmenu', (e) => { e.preventDefault(); menu(ctx.models.get(row.dataset.id) || m); });
        row.addEventListener('click', (e) => { if (fired) { fired = false; e.stopPropagation(); } });
      }

      // ---- sending a photo, a file or a voice note ----
      async function sendBlob(blob, kind, name, extra) {
        const c = await config();
        const limit = (c.max_bytes && c.max_bytes[kind]) || 0;
        if (limit && blob.size > limit) { toast('That is too large to send here (limit ' + size(limit) + ').'); return; }
        toast('Sending\u2026');
        try {
          const sealed = await seal(key(), new Uint8Array(await blob.arrayBuffer()));
          const up = await api(ctx.base + '/attach', { kind, data: toB64(sealed) });
          await ctx.send('', { att: Object.assign({ id: up.id, kind, name, type: blob.type, size: blob.size }, extra || {}), local: blob });
        } catch (e) { toast(e.message || 'Could not send that'); }
      }
      function pick(kind) {
        const inp = el('input'); inp.type = 'file'; inp.accept = kind === 'image' ? 'image/*' : '*/*';
        inp.onchange = async () => { const f = inp.files && inp.files[0]; if (!f) return; sendBlob(kind === 'image' ? await prepImage(f) : f, kind === 'image' && !/^image\//.test(f.type) ? 'file' : kind, f.name); };
        inp.click();
      }
      let recording = null;
      async function record(form) {
        if (recording) return;
        let stream;
        try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (e) { toast('The microphone is turned off for allovchat.'); return; }
        const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'].find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t));
        const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined), chunks = [], t0 = Date.now();
        rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
        const bar = el('div', 'recbar'), tm = el('b', null, '0:00'), no = el('button', 'icon-btn', '\u00d7'), go = el('button', 'icon-btn send'); go.innerHTML = ICON.send;
        no.type = 'button'; go.type = 'button'; no.setAttribute('aria-label', 'Cancel recording'); go.setAttribute('aria-label', 'Send voice note');
        const dot = el('i', 'recdot'); bar.append(dot, tm, el('span', 'grow'), no, go); form.hidden = true; ctx.foot.append(bar);
        const tick = setInterval(() => { const s = (Date.now() - t0) / 1000; tm.textContent = dur(s); if (s >= 300) finish(true); }, 250);
        const stop = () => { clearInterval(tick); stream.getTracks().forEach((t) => t.stop()); bar.remove(); form.hidden = false; recording = null; };
        const finish = (send) => {
          rec.onstop = () => {
            const seconds = (Date.now() - t0) / 1000; stop();
            if (send && seconds > 0.7 && chunks.length) { const b = new Blob(chunks, { type: rec.mimeType || 'audio/webm' }); sendBlob(b, 'voice', 'Voice note', { dur: Math.round(seconds) }); }
          };
          try { rec.stop(); } catch (e) { stop(); }
        };
        no.onclick = () => finish(false); go.onclick = () => finish(true);
        recording = rec; rec.start(); haptic('select');
      }
      function decorateComposer(form, input, sendBtn) {
        config().then((c) => {
          if (!c.enabled || !st().e2e || !key()) return;
          const clip = el('button', 'icon-btn'); clip.type = 'button'; clip.innerHTML = ICON.clip; clip.setAttribute('aria-label', 'Attach');
          clip.onclick = () => sheet('Send', (box, close) => {
            const list = el('div', 'opts');
            [['Photo', () => pick('image')], ['File', () => pick('file')]].forEach(([l, fn]) => { const b = el('button', 'btn soft wide', l); b.type = 'button'; b.onclick = () => { close(); fn(); }; list.append(b); });
            box.append(list);
          });
          const mic = el('button', 'icon-btn send'); mic.type = 'button'; mic.innerHTML = ICON.mic; mic.setAttribute('aria-label', 'Record a voice note'); mic.onclick = () => record(form);
          form.insertBefore(clip, input); form.insertBefore(mic, sendBtn);
          const sync = () => { const empty = !input.value.trim(); mic.hidden = !empty; sendBtn.hidden = empty; };
          input.addEventListener('input', sync); new MutationObserver(sync).observe(sendBtn, { attributes: true, attributeFilter: ['disabled'] }); sync();
        });
      }

      // ---- disappearing messages and export ----
      const TIMES = [[0, 'Off'], [300, '5 minutes'], [3600, '1 hour'], [86400, '1 day'], [604800, '1 week']];
      function disappearSheet() {
        sheet('Disappearing messages', (box, close) => {
          box.append(el('p', 'fine', 'New messages in this chat disappear for both of you after this long. It doesn\u2019t change messages already sent, and either of you can turn it off.'));
          const cur = st().disappear_secs || 0, list = el('div', 'opts'); list.setAttribute('role', 'radiogroup');
          TIMES.forEach(([s, l]) => {
            const lab = el('label', 'opt'), r = el('input'); r.type = 'radio'; r.name = 'ds'; r.checked = s === cur;
            r.onchange = async () => { try { await api(ctx.base + '/disappear', { secs: s }); haptic('success'); close(); toast(s ? 'New messages will disappear after ' + l : 'Disappearing messages are off'); ctx.reload(); } catch (e) { toast(e.message); } };
            lab.append(r, el('span', null, l)); list.append(lab);
          });
          box.append(list);
        });
      }
      function exportChat() {
        confirmSheet('Export this chat?', 'The file is plain text, not encrypted. Anyone who gets it can read the whole conversation.', 'Export', async () => {
          const s = st(), lines = s.messages.filter((m) => !m.deleted).map((m) => '[' + new Date(m.ts).toLocaleString() + '] ' + (m.side === ctx.side ? 'You' : s.peer) + ': ' + (m.text || '') + (m.att ? ' [' + (m.att.kind || 'file') + ': ' + (m.att.name || '') + ']' : ''));
          const text = s.label + ' \u00b7 ' + s.peer + '\n\n' + lines.join('\n') + '\n', name = 'allovchat-' + String(s.peer).replace(/[^\w-]+/g, '-') + '.txt';
          if (A && typeof A.saveFile === 'function') A.saveFile(name, 'text/plain', toB64(new TextEncoder().encode(text)));
          else { const a = el('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' })); a.download = name; a.click(); }
        });
      }
      return { attachment, bindMenu, decorateComposer, react, disappearSheet, exportChat };
    }
  };
})();
