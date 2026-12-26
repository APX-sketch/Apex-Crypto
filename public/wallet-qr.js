/* Apex wallet — مولّد رموز QR محلي (بدون أي طلب شبكة)
   يدعم النمط الرقمي/البايت حتى الإصدار 10 ومستوى التصحيح M.
   الاستخدام: ApexQR.svg(text, {size:200, dark:'#111', light:'#fff'}) */
(function (root) {
  'use strict';
  var EXP = new Array(512), LOG = new Array(256);
  (function () { var x = 1; for (var i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; } for (i = 255; i < 512; i++) EXP[i] = EXP[i - 255]; })();
  function gmul(a, b) { return (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]]; }

  /* جدول كتل التصحيح M: [ecPerBlock, blocksG1, dataG1, blocksG2, dataG2] */
  var RS_M = [null,
    [10, 1, 16, 0, 0], [16, 1, 28, 0, 0], [26, 1, 44, 0, 0], [18, 2, 32, 0, 0], [24, 2, 43, 0, 0],
    [16, 4, 27, 0, 0], [18, 4, 31, 0, 0], [22, 2, 38, 2, 39], [22, 3, 36, 2, 37], [26, 4, 43, 1, 44]
  ];
  var ALIGN = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

  function rsBlocks(version) {
    var t = RS_M[version]; if (!t) throw new Error('qr_version_unsupported');
    var out = [], i;
    for (i = 0; i < t[1]; i++) out.push({ total: t[2] + t[0], data: t[2] });
    for (i = 0; i < t[3]; i++) out.push({ total: t[4] + t[0], data: t[4] });
    return { ec: t[0], blocks: out };
  }
  function dataCapacity(version) { var rs = rsBlocks(version), n = 0; rs.blocks.forEach(function (b) { n += b.data; }); return n; }

  function genPoly(n) { /* معاملات كثيرة الحدود المولّدة بدرجة n */
    var p = [1];
    for (var i = 0; i < n; i++) {
      var q = new Array(p.length + 1); for (var k = 0; k < q.length; k++) q[k] = 0;
      for (k = 0; k < p.length; k++) { q[k] ^= p[k]; q[k + 1] ^= gmul(p[k], EXP[i]); }
      p = q;
    }
    return p;
  }
  function eccFor(data, ecLen) {
    var gen = genPoly(ecLen), res = new Array(data.length + ecLen);
    for (var i = 0; i < data.length; i++) res[i] = data[i];
    for (i = data.length; i < res.length; i++) res[i] = 0;
    for (i = 0; i < data.length; i++) {
      var factor = res[i]; if (!factor) continue;
      for (var j = 0; j < gen.length; j++) res[i + j] ^= gmul(gen[j], factor);
    }
    return res.slice(data.length);
  }

  function utf8Bytes(text) {
    var out = [];
    if (typeof TextEncoder !== 'undefined') return Array.prototype.slice.call(new TextEncoder().encode(text));
    var s = unescape(encodeURIComponent(text));
    for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
    return out;
  }

  function encode(text, version) {
    var bytes = utf8Bytes(text), bits = [];
    function push(val, len) { for (var i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); }
    push(4, 4);
    push(bytes.length, version < 10 ? 8 : 16);
    for (var i = 0; i < bytes.length; i++) push(bytes[i], 8);
    var capBits = dataCapacity(version) * 8;
    if (bits.length > capBits) throw new Error('qr_data_too_long');
    for (i = 0; i < 4 && bits.length < capBits; i++) bits.push(0);
    while (bits.length % 8) bits.push(0);
    var data = [];
    for (i = 0; i < bits.length; i += 8) { var b = 0; for (var j = 0; j < 8; j++) b = (b << 1) | bits[i + j]; data.push(b); }
    var pad = [0xEC, 0x11], k = 0;
    while (data.length < dataCapacity(version)) data.push(pad[k++ % 2]);
    return data;
  }

  function buildCodewords(text, version) {
    var rs = rsBlocks(version), data = encode(text, version), blocks = [], pos = 0, i, j;
    for (i = 0; i < rs.blocks.length; i++) {
      var d = data.slice(pos, pos + rs.blocks[i].data); pos += rs.blocks[i].data;
      blocks.push({ data: d, ec: eccFor(d, rs.ec) });
    }
    var out = [];
    var maxLen = 0; for (j = 0; j < blocks.length; j++) maxLen = Math.max(maxLen, blocks[j].data.length);
    for (i = 0; i < maxLen; i++) for (j = 0; j < blocks.length; j++) if (i < blocks[j].data.length) out.push(blocks[j].data[i]);
    for (i = 0; i < rs.ec; i++) for (j = 0; j < blocks.length; j++) out.push(blocks[j].ec[i]);
    return out;
  }

  function pickVersion(text) {
    var len = utf8Bytes(text).length;
    for (var v = 1; v <= 10; v++) {
      var countBits = v < 10 ? 8 : 16;
      if (4 + countBits + len * 8 <= dataCapacity(v) * 8) return v;
    }
    throw new Error('qr_data_too_long');
  }

  function bch(data, gen, degree) {
    var d = data << degree;
    for (var i = 24; i >= degree; i--) if ((d >>> i) & 1) d ^= gen << (i - degree);
    return (data << degree) | d;
  }
  function bchFormat(mask) { return bch(mask, 0x537, 10) ^ 0x5412; } /* مستوى M = 00 */
  function bchVersion(version) { return bch(version, 0x1F25, 12); }

  function Matrix(version) {
    var n = 17 + 4 * version;
    this.n = n; this.version = version;
    this.m = []; this.res = [];
    for (var y = 0; y < n; y++) { this.m.push(new Array(n).fill(0)); this.res.push(new Array(n).fill(false)); }
  }
  Matrix.prototype.setFn = function (x, y, dark) { if (x < 0 || y < 0 || x >= this.n || y >= this.n) return; this.m[y][x] = dark ? 1 : 0; this.res[y][x] = true; };
  Matrix.prototype.finder = function (cx, cy) {
    for (var dy = -4; dy <= 4; dy++) for (var dx = -4; dx <= 4; dx++) {
      var dist = Math.max(Math.abs(dx), Math.abs(dy));
      this.setFn(cx + dx, cy + dy, dist === 3 || dist <= 1);
    }
  };
  Matrix.prototype.setup = function () {
    var n = this.n, i, j; this.finder(3, 3); this.finder(n - 4, 3); this.finder(3, n - 4);
    for (i = 0; i < n; i++) { /* timing */
      if (!this.res[6][i]) this.setFn(i, 6, i % 2 === 0);
      if (!this.res[i][6]) this.setFn(6, i, i % 2 === 0);
    }
    var pos = ALIGN[this.version - 1], pk = pos.length;
    for (i = 0; i < pk; i++) for (j = 0; j < pk; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === pk - 1) || (i === pk - 1 && j === 0)) continue;
      var cx = pos[i], cy = pos[j];
      for (var dy = -2; dy <= 2; dy++) for (var dx = -2; dx <= 2; dx++) {
        this.setFn(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    }
    /* dark module + format placeholder */
    this.setFn(8, n - 8, true);
    for (i = 0; i < 9; i++) { if (i !== 6) { this.setFn(8, i, false); this.setFn(i, 8, false); } }
    for (i = 0; i < 8; i++) { this.setFn(8, n - 1 - i, false); this.setFn(n - 1 - i, 8, false); }
    if (this.version >= 7) {
      var bits = bchVersion(this.version);
      for (i = 0; i < 18; i++) {
        var dark2 = ((bits >>> i) & 1) === 1;
        var a = Math.floor(i / 3), b = i % 3;
        this.setFn(n - 11 + b, a, dark2);
        this.setFn(a, n - 11 + b, dark2);
      }
    }
  };
  Matrix.prototype.placeData = function (codewords) {
    var n = this.n, bit = 0, total = codewords.length * 8, up = true;
    for (var x = n - 1; x >= 1; x -= 2) {
      if (x === 6) x = 5;
      for (var i = 0; i < n; i++) {
        var y = up ? n - 1 - i : i;
        for (var j = 0; j < 2; j++) {
          var xx = x - j, dark = false;
          if (this.res[y][xx]) continue;
          if (bit < total) { dark = ((codewords[bit >>> 3] >>> (7 - (bit & 7))) & 1) === 1; bit++; }
          this.m[y][xx] = dark ? 1 : 0;
        }
      }
      up = !up;
    }
  };
  function maskFn(mask, x, y) {
    switch (mask) {
      case 0: return (x + y) % 2 === 0;
      case 1: return y % 2 === 0;
      case 2: return x % 3 === 0;
      case 3: return (x + y) % 3 === 0;
      case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
      case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
      case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
      case 7: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
    }
    return false;
  }
  Matrix.prototype.applyMask = function (mask) {
    for (var y = 0; y < this.n; y++) for (var x = 0; x < this.n; x++) if (!this.res[y][x] && maskFn(mask, x, y)) this.m[y][x] ^= 1;
  };
  Matrix.prototype.setFormat = function (mask) {
    var n = this.n, bits = bchFormat(mask), i;
    for (i = 0; i < 15; i++) {
      var dark = ((bits >>> i) & 1) === 1;
      if (i < 6) this.setFn(8, i, dark);
      else if (i < 8) this.setFn(8, i + 1, dark);
      else this.setFn(8, n - 15 + i, dark);
      if (i < 8) this.setFn(n - 1 - i, 8, dark);
      else if (i < 9) this.setFn(7, 8, dark);
      else this.setFn(14 - i, 8, dark);
    }
    this.setFn(8, n - 8, true);
  };
  function penalty(m) {
    var n = m.length, s = 0, x, y, run, i;
    for (y = 0; y < n; y++) { run = 1; for (x = 1; x < n; x++) { if (m[y][x] === m[y][x - 1]) { run++; if (run === 5) s += 3; else if (run > 5) s += 1; } else run = 1; } }
    for (x = 0; x < n; x++) { run = 1; for (y = 1; y < n; y++) { if (m[y][x] === m[y - 1][x]) { run++; if (run === 5) s += 3; else if (run > 5) s += 1; } else run = 1; } }
    for (y = 0; y < n - 1; y++) for (x = 0; x < n - 1; x++) { var v = m[y][x]; if (v === m[y][x + 1] && v === m[y + 1][x] && v === m[y + 1][x + 1]) s += 3; }
    var pat1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0], pat2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
    function matchRow(get, len) {
      for (var i = 0; i < len; i++) {
        var ok1 = true, ok2 = true;
        for (var k = 0; k < 11; k++) { if (get(i, k) !== pat1[k]) ok1 = false; if (get(i, k) !== pat2[k]) ok2 = false; }
        if (ok1 || ok2) s += 40;
      }
    }
    for (y = 0; y < n; y++) matchRow(function (a, b) { return m[y][a + b]; }, n - 10);
    for (x = 0; x < n; x++) matchRow(function (a, b) { return m[a + b][x]; }, n - 10);
    var dark = 0; for (y = 0; y < n; y++) for (x = 0; x < n; x++) dark += m[y][x];
    var pct = Math.abs(dark * 100 / (n * n) - 50); s += Math.floor(pct / 5) * 10;
    return s;
  }

  function matrix(text, opts) {
    opts = opts || {};
    var version = opts.version || pickVersion(text);
    var codewords = buildCodewords(text, version), best = null, bestMask = 0, bestScore = Infinity;
    if (opts.mask != null) bestMask = opts.mask;
    var candidates = opts.mask != null ? [opts.mask] : [0, 1, 2, 3, 4, 5, 6, 7];
    for (var c = 0; c < candidates.length; c++) {
      var mx = new Matrix(version); mx.setup(); mx.placeData(codewords);
      mx.applyMask(candidates[c]); mx.setFormat(candidates[c]);
      var sc = penalty(mx.m);
      if (sc < bestScore) { bestScore = sc; best = mx; bestMask = candidates[c]; }
    }
    return { size: best.n, modules: best.m, version: version, mask: bestMask };
  }

  function svg(text, opts) {
    opts = opts || {};
    var m = matrix(text, opts), n = m.size, q = opts.quiet == null ? 4 : opts.quiet, total = n + q * 2;
    var dark = opts.dark || '#111827', light = opts.light || '#ffffff';
    var d = '';
    for (var y = 0; y < n; y++) for (var x = 0; x < n; x++) if (m.modules[y][x]) d += 'M' + (x + q) + ' ' + (y + q) + 'h1v1h-1z';
    var size = opts.size ? ' width="' + opts.size + '" height="' + opts.size + '"' : '';
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + total + ' ' + total + '"' + size + ' shape-rendering="crispEdges" role="img" aria-label="QR">' +
      '<rect width="' + total + '" height="' + total + '" fill="' + light + '"/><path d="' + d + '" fill="' + dark + '"/></svg>';
  }

  root.ApexQR = { matrix: matrix, svg: svg, versionFor: pickVersion };
})(typeof window !== 'undefined' ? window : globalThis);
