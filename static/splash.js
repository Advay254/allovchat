// The opening animation for the Android app (the website never loads this). It plays once each time the app starts, on top of
// the page, which keeps loading and drawing underneath. A tap, or the Back button, skips it. It has no logo: just the wordmark text.
(function () {
  if (!window.AndroidApp) return;
  // A browser driven by a test script (such as the CI flow test) skips the show: its clicks would land on the animation instead of the screen.
  if (navigator.webdriver) return;
  try { if (sessionStorage.getItem('splash')) return; sessionStorage.setItem('splash', '1'); } catch (e) {}
  const reduce = matchMedia('(prefers-reduced-motion:reduce)').matches;
  const css = "#splash{position:fixed;inset:0;z-index:100;background:#183FAD;color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:14px;padding:24px;overflow:hidden;transition:opacity .25s ease;touch-action:manipulation}\n#splash .stage{position:relative;display:inline-block}\n#splash .wm{font:400 56px/1 Anton,Impact,'Arial Narrow',sans-serif;letter-spacing:.02em;color:#fff;white-space:nowrap}\n#splash .wm span{display:inline-block}#splash .wm .y{color:#F1BF0A}\n#splash .ghost{position:absolute;left:0;top:0;width:60px;height:60px;overflow:visible;pointer-events:none}\n#splash .tag{margin:22px 0 0;font-size:14px;color:rgba(255,255,255,.88)}\n#splash .drop{position:absolute;left:var(--cx,50%);top:var(--cy,50%);width:68px;height:68px;fill:#14151D;opacity:0;z-index:2;pointer-events:none}\n#splash .goo{position:absolute;inset:0;filter:url(#sp-goo);pointer-events:none;z-index:3}\n#splash .goo i{position:absolute;left:var(--cx,50%);top:var(--cy,50%);width:70px;height:70px;margin:-35px 0 0 -35px;border-radius:50%;background:#14151D;transform:scale(0)}\n";
  const st0 = document.createElement('style'); st0.textContent = css; document.head.append(st0);
  const ov = document.createElement('div');
  ov.id = 'splash'; ov.setAttribute('aria-hidden', 'true');
  const goo = [[0, 0, 2.3, 0], [-60, -8, 2.2, .08], [60, 8, 2.2, .08], [-120, 0, 2, .16], [120, -6, 2, .16], [-175, 6, 1.8, .26], [175, -6, 1.8, .26], [-90, -32, 1.7, .12], [90, 32, 1.7, .12], [-30, 34, 1.7, .1], [30, -34, 1.7, .1], [-100, -55, 2.2, .1], [-140, -40, 1.8, .18], [-60, -50, 1.8, .14]]
    .map((g) => '<i data-x="' + g[0] + '" data-y="' + g[1] + '" data-s="' + g[2] + '" data-d="' + g[3] + '"></i>').join('');
  ov.innerHTML = '<svg width="0" height="0" style="position:absolute"><defs><filter id="sp-goo"><feGaussianBlur in="SourceGraphic" stdDeviation="9"/><feColorMatrix values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 24 -10"/></filter>'
    + '<symbol id="sp-gd" viewBox="0 0 24 24"><path fill-rule="evenodd" d="M12 2.5a7.5 7.5 0 0 0-7.5 7.5v11l2.5-2 2.5 2 2.5-2 2.5 2 2.5-2 2.5 2V10A7.5 7.5 0 0 0 12 2.5zM9 9.4a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6zm6 0a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6z"/></symbol></defs></svg>'
    + '<div class="stage" id="sp-stage"><div class="wm" id="sp-wm"></div>'
    + '<svg class="ghost" id="sp-g" viewBox="0 0 24 24"><path fill="#F1BF0A" d="M12 2.5a7.5 7.5 0 0 0-7.5 7.5v11l2.5-2 2.5 2 2.5-2 2.5 2 2.5-2 2.5 2V10A7.5 7.5 0 0 0 12 2.5z"/><circle cx="9.2" cy="10" r="2.3" fill="#fff"/><circle cx="14.8" cy="10" r="2.3" fill="#fff"/><g id="sp-pup"><circle cx="9.2" cy="10.2" r="1.1" fill="#14151d"/><circle cx="14.8" cy="10.2" r="1.1" fill="#14151d"/></g></svg></div>'
    + '<p class="tag" id="sp-tg">Private chats on your own server</p>'
    + '<svg class="drop" id="sp-drp"><use href="#sp-gd"/></svg>'
    + '<div class="goo" id="sp-blob">' + goo + '<i class="fill"></i></div>';
  document.body.prepend(ov);
  const $ = (id) => document.getElementById(id);
  const anims = []; let done = false, timer = 0;
  const finish = () => {
    if (done) return; done = true; clearTimeout(timer); anims.forEach((a) => { try { a.cancel(); } catch (e) {} });
    ov.style.opacity = '0'; ov.style.pointerEvents = 'none'; setTimeout(() => ov.remove(), 280);
    window.dispatchEvent(new Event('allov:splash-end'));
  };
  ov.addEventListener('click', finish); ov.addEventListener('touchstart', finish, { passive: true });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' || e.key === 'Backspace') finish(); });
  const wm = $('sp-wm'); [...'AllovChat'].forEach((c, i) => { const s = document.createElement('span'); s.textContent = c; if (i > 4) s.className = 'y'; wm.appendChild(s); });

  if (reduce) { $('sp-g').style.display = 'none'; $('sp-drp').style.display = 'none'; $('sp-blob').style.display = 'none'; $('sp-tg').style.opacity = 1; timer = setTimeout(finish, 1200); return; }
  $('sp-tg').style.opacity = 0;
  const run = (el, f, o) => { const x = el.animate(f, { fill: 'both', ...o }); anims.push(x); return x; };
  (async () => {
    try { await Promise.race([document.fonts.load('56px Anton'), new Promise((r) => setTimeout(r, 400))]); } catch (e) {}
    if (done) return;
    const sp = ov, st = $('sp-stage'), g = $('sp-g'), pu = $('sp-pup'), tg = $('sp-tg'), dr = $('sp-drp'), gl = $('sp-blob');
    run(wm, [{ opacity: 0, transform: 'scale(.94)' }, { opacity: 1, transform: 'scale(1)' }], { duration: 600, easing: 'ease-out' });
    const L = wm.children[1], mk = document.createElement('i'); mk.style.cssText = 'display:inline-block;width:0;height:0'; wm.appendChild(mk);
    const sr = st.getBoundingClientRect(), lr = L.getBoundingClientRect(), pr = sp.getBoundingClientRect(), base = mk.getBoundingClientRect().top - sr.top; mk.remove();
    const cx = sr.left - pr.left + sr.width / 2, cy = sr.top - pr.top + sr.height / 2;
    sp.style.setProperty('--cx', cx + 'px'); sp.style.setProperty('--cy', cy + 'px');
    const c = document.createElement('canvas').getContext('2d'); c.font = '56px Anton';
    const capH = c.measureText('l').actualBoundingBoxAscent || 44, ground = base - capH;
    const GW = 60, lx = lr.left - sr.left + lr.width / 2 - GW / 2, y0 = ground - GW * 0.875, drop = capH * 0.7;
    const T1 = 1700, T2 = 200, T3 = 1100, TT = T1 + T2 + T3, tp = T1 + T2;
    const sx0 = lx + Math.max(sr.width, 380) / 2 + 160, d = (sx0 - lx) / 4, H = 46;
    // squash on landing and stretch in the air
    const sq = (u) => { const e = Math.max(0, .18 - u, u - .82) / .18; const sy = 1 + .13 * (1 - e) - .2 * e; return [1 / sy, sy]; };
    const pose = (ms) => {
      let x, y, r = 0, sx = 1, sy = 1;
      if (ms < T1) { const t = ms / T1 * 4, k = Math.min(3, Math.floor(t)), u = t - k; x = sx0 - (k + u) * d; y = y0 - 4 * H * u * (1 - u); [sx, sy] = sq(u); r = -7 * Math.sin(u * Math.PI); }
      else if (ms < tp) { const u = (ms - T1) / T2; x = lx; y = y0 + drop * u * u; sy = 1 - .12 * Math.sin(u * Math.PI); sx = 1 / sy; }
      else { const u = (ms - tp) / T3; x = lx; y = y0 + drop; r = u < .3 ? -14 * Math.sin(u / .3 * Math.PI / 2) : u < .7 ? -14 + 28 * ((u - .3) / .4) : 14 * (1 - (u - .7) / .3); }
      return 'translate(' + x + 'px,' + y + 'px) rotate(' + r + 'deg) scale(' + sx + ',' + sy + ')';
    };
    const N = Math.round(TT / 16), fr = []; for (let i = 0; i <= N; i++) fr.push({ transform: pose(i / N * TT), offset: i / N });
    g.style.transformOrigin = (GW / 2) + 'px ' + (GW * 0.875) + 'px';
    run(g, fr, { duration: TT, easing: 'linear' });
    // the ghost stomps the first "l" flat
    L.style.transformOrigin = '50% ' + (base - (lr.top - sr.top)) + 'px';
    const o = (ms) => ms / TT;
    run(L, [{ transform: 'scaleY(1)', offset: 0 }, { transform: 'scaleY(1)', offset: o(T1 - 50) }, { transform: 'scaleY(.3)', offset: o(T1 + 130) }, { transform: 'scaleY(.3)', offset: 1 }], { duration: TT, easing: 'ease-out' });
    // the eyes look left, then right
    const PD = TT + 700, po = (ms) => ms / PD;
    run(pu, [{ transform: 'translate(0px,0px)', offset: 0 }, { transform: 'translate(0px,0px)', offset: po(T1) }, { transform: 'translate(-1.4px,0px)', offset: po(tp + 330) }, { transform: 'translate(1.4px,0px)', offset: po(tp + 715) }, { transform: 'translate(0px,0px)', offset: po(TT) }, { transform: 'translate(0px,-1.5px)', offset: po(TT + 300) }, { transform: 'translate(0px,-1.5px)', offset: 1 }], { duration: PD });
    run(tg, [{ opacity: 0 }, { opacity: 1 }], { duration: 500, delay: tp + 200 });
    // a black ghost-shaped drop falls from the top, then black goo spreads from where it lands and swallows everything
    const dy = cy + 100, FALL = 600, IMP = TT + FALL;
    run(dr, [{ opacity: 0, transform: 'translate(-50%,calc(-50% - ' + dy + 'px)) scale(.85,1.3)', offset: 0 }, { opacity: 1, transform: 'translate(-50%,calc(-50% - ' + dy + 'px)) scale(.85,1.3)', offset: .02 }, { opacity: 1, transform: 'translate(-50%,-50%) scale(.85,1.3)', offset: .88 }, { opacity: 0, transform: 'translate(-50%,-50%) scale(1.6,.5)', offset: 1 }], { duration: FALL, delay: TT, easing: 'cubic-bezier(.55,0,1,.45)' });
    gl.querySelectorAll('i:not(.fill)').forEach((e) => { const x = +e.dataset.x, y = +e.dataset.y, s = +e.dataset.s, dl = +e.dataset.d; run(e, [{ transform: 'translate(' + x + 'px,' + y + 'px) scale(0)' }, { transform: 'translate(' + x + 'px,' + y + 'px) scale(' + s + ')' }], { duration: 750, delay: IMP + dl * 1000, easing: 'ease-out' }); });
    run(gl.querySelector('.fill'), [{ transform: 'scale(0)' }, { transform: 'scale(34)' }], { duration: 1000, delay: IMP + 800, easing: 'ease-in' });
    timer = setTimeout(finish, 5900);
  })();
})();
