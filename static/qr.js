// A small QR code drawer, so a link's QR code is made on the phone and works with no connection. Byte mode, error correction level M,
// versions 1 to 10 (up to 213 characters), which is far more than a link needs. qrSvg(text) returns SVG markup, or '' if the text is too long.
(function () {
  const DATA = [null, [16, 10, [[1, 16]]], [28, 16, [[1, 28]]], [44, 26, [[1, 44]]], [64, 18, [[2, 32]]], [86, 24, [[2, 43]]], [108, 16, [[4, 27]]], [124, 18, [[4, 31]]], [154, 22, [[2, 38], [2, 39]]], [182, 22, [[3, 36], [2, 37]]], [216, 26, [[4, 43], [1, 44]]]];
  const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
  const EXP = new Array(512), LOG = new Array(256);
  for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
  function rsGen(n) { let g = [1]; for (let i = 0; i < n; i++) { const next = new Array(g.length + 1).fill(0); for (let j = 0; j < g.length; j++) { next[j] ^= g[j]; next[j + 1] ^= mul(g[j], EXP[i]); } g = next; } return g; }
  function rsEncode(data, n) { const g = rsGen(n), res = data.concat(new Array(n).fill(0)); for (let i = 0; i < data.length; i++) { const c = res[i]; if (c) for (let j = 0; j < g.length; j++) res[i + j] ^= mul(g[j], c); } return res.slice(data.length); }
  const bch = (v, gen, bits) => { let d = v << bits; const hb = (x) => 31 - Math.clz32(x); while (hb(d) >= hb(gen)) d ^= gen << (hb(d) - hb(gen)); return (v << bits) | d; };

  function make(text) {
    const bytes = Array.from(new TextEncoder().encode(text));
    let ver = 0;
    for (let v = 1; v <= 10; v++) { const cap = DATA[v][0] * 8 - 4 - (v < 10 ? 8 : 16) - 4; if (bytes.length * 8 <= cap) { ver = v; break; } }
    if (!ver) return null;
    const [total, ecn, groups] = DATA[ver];
    // bits: mode 0100, length, data, terminator, padding
    const bits = []; const put = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >> i) & 1); };
    put(4, 4); put(bytes.length, ver < 10 ? 8 : 16); bytes.forEach((b) => put(b, 8));
    for (let i = 0; i < 4 && bits.length < total * 8; i++) bits.push(0);
    while (bits.length % 8) bits.push(0);
    const cw = []; for (let i = 0; i < bits.length; i += 8) { let v = 0; for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j]; cw.push(v); }
    for (let pad = 0xec; cw.length < total; pad ^= 0xec ^ 0x11) cw.push(pad);
    // split into blocks, add error correction, interleave
    const blocks = []; let pos = 0;
    groups.forEach(([count, size]) => { for (let i = 0; i < count; i++) { const d = cw.slice(pos, pos + size); pos += size; blocks.push({ d, e: rsEncode(d, ecn) }); } });
    const out = []; const maxD = Math.max(...blocks.map((b) => b.d.length));
    for (let i = 0; i < maxD; i++) blocks.forEach((b) => { if (i < b.d.length) out.push(b.d[i]); });
    for (let i = 0; i < ecn; i++) blocks.forEach((b) => out.push(b.e[i]));
    const stream = []; out.forEach((b) => put2(stream, b)); function put2(a, v) { for (let i = 7; i >= 0; i--) a.push((v >> i) & 1); }

    const n = 17 + ver * 4, M = Array.from({ length: n }, () => new Array(n).fill(null)), F = Array.from({ length: n }, () => new Array(n).fill(false));
    const set = (r, c, v, fn) => { if (r < 0 || c < 0 || r >= n || c >= n) return; M[r][c] = v; if (fn) F[r][c] = true; };
    const finder = (r, c) => { for (let i = -1; i <= 7; i++) for (let j = -1; j <= 7; j++) { const on = i >= 0 && i <= 6 && j >= 0 && j <= 6 && (i === 0 || i === 6 || j === 0 || j === 6 || (i >= 2 && i <= 4 && j >= 2 && j <= 4)); set(r + i, c + j, on, true); } };
    finder(0, 0); finder(0, n - 7); finder(n - 7, 0);
    for (let i = 8; i < n - 8; i++) { set(6, i, i % 2 === 0, true); set(i, 6, i % 2 === 0, true); }
    const al = ALIGN[ver];
    al.forEach((r) => al.forEach((c) => { if ((r === 6 && c === 6) || (r === 6 && c === al[al.length - 1]) || (c === 6 && r === al[al.length - 1])) return; for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) set(r + i, c + j, Math.max(Math.abs(i), Math.abs(j)) !== 1, true); }));
    set(n - 8, 8, true, true); // the dark module
    // reserve format and version areas
    for (let i = 0; i < 9; i++) { if (M[8][i] === null) set(8, i, false, true); if (M[i][8] === null) set(i, 8, false, true); }
    for (let i = 0; i < 8; i++) { if (M[8][n - 1 - i] === null) set(8, n - 1 - i, false, true); if (M[n - 1 - i][8] === null) set(n - 1 - i, 8, false, true); }
    if (ver >= 7) { const vi = bch(ver, 0x1f25, 12); for (let i = 0; i < 18; i++) { const b = ((vi >> i) & 1) === 1, a = Math.floor(i / 3), c = (i % 3) + n - 11; set(a, c, b, true); set(c, a, b, true); } }
    // data in the zigzag
    let bi = 0, up = true;
    for (let c = n - 1; c > 0; c -= 2) {
      if (c === 6) c--;
      for (let k = 0; k < n; k++) { const r = up ? n - 1 - k : k; for (let d = 0; d < 2; d++) { const cc = c - d; if (!F[r][cc] && M[r][cc] === null) { M[r][cc] = bi < stream.length ? stream[bi++] === 1 : false; } } }
      up = !up;
    }
    const masks = [(r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0, (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0, (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0];
    const build = (mi) => {
      const G = M.map((row, r) => row.map((v, c) => (F[r][c] ? v : (v !== masks[mi](r, c)))));
      const fmt = bch((0 << 3) | mi, 0x537, 10) ^ 0x5412;
      for (let i = 0; i < 15; i++) {
        const b = ((fmt >> i) & 1) === 1;
        if (i < 6) G[i][8] = b; else if (i < 8) G[i + 1][8] = b; else G[n - 15 + i][8] = b;
        if (i < 8) G[8][n - 1 - i] = b; else if (i < 9) G[8][15 - i] = b; else G[8][14 - i] = b;
      }
      G[n - 8][8] = true;
      return G;
    };
    const penalty = (G) => {
      let p = 0;
      for (let r = 0; r < n; r++) for (const line of [G[r], G.map((row) => row[r])]) { let run = 1; for (let i = 1; i < n; i++) { if (line[i] === line[i - 1]) { run++; if (run === 5) p += 3; else if (run > 5) p++; } else run = 1; } }
      for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) { const v = G[r][c]; if (v === G[r][c + 1] && v === G[r + 1][c] && v === G[r + 1][c + 1]) p += 3; }
      const pat = [true, false, true, true, true, false, true, false, false, false, false], rev = pat.slice().reverse();
      const has = (line, i, q) => q.every((v, k) => line[i + k] === v);
      for (let r = 0; r < n; r++) for (const line of [G[r], G.map((row) => row[r])]) for (let i = 0; i + 11 <= n; i++) if (has(line, i, pat) || has(line, i, rev)) p += 40;
      let dark = 0; G.forEach((row) => row.forEach((v) => { if (v) dark++; }));
      p += Math.floor(Math.abs(dark * 20 - n * n * 10) / (n * n)) * 10;
      return p;
    };
    let best = null, bp = Infinity;
    for (let mi = 0; mi < 8; mi++) { const G = build(mi), p = penalty(G); if (p < bp) { bp = p; best = G; } }
    return best;
  }

  // `quiet` is the blank border in modules (the standard asks for 4). `fg` and `bg` are colours.
  window.qrSvg = function (text, opts) {
    const o = opts || {}, G = make(String(text)); if (!G) return '';
    const q = o.quiet == null ? 4 : o.quiet, n = G.length, s = n + q * 2; let d = '';
    G.forEach((row, r) => { let c = 0; while (c < n) { if (row[c]) { let e = c; while (e < n && row[e]) e++; d += 'M' + (c + q) + ' ' + (r + q) + 'h' + (e - c) + 'v1h-' + (e - c) + 'z'; c = e; } else c++; } });
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + s + ' ' + s + '" shape-rendering="crispEdges" role="img" aria-label="' + (o.label || 'QR code') + '"><rect width="' + s + '" height="' + s + '" fill="' + (o.bg || '#fff') + '"/><path d="' + d + '" fill="' + (o.fg || '#14151D') + '"/></svg>';
  };
})();
