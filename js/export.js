/* Export encoders: GIF89a (own LZW encoder) and APNG (PNG chunk assembly).
 * Both run fully locally. GIF transparency is 1-bit; APNG keeps full alpha. */
(function (global) {
  'use strict';
  var C = global.PixelConvert;
  var Z = global.PixelZip;

  /* ---------------- GIF ---------------- */
  function lzwEncode(indices, minCodeSize) {
    var clear = 1 << minCodeSize;
    var eoi = clear + 1;
    var next = eoi + 1;
    var codeSize = minCodeSize + 1;
    var dict = new Map();
    var out = [];
    var bitBuf = 0, bitLen = 0;
    function emit(code) {
      bitBuf |= code << bitLen;
      bitLen += codeSize;
      while (bitLen >= 8) { out.push(bitBuf & 255); bitBuf >>= 8; bitLen -= 8; }
    }
    emit(clear);
    var prefix = indices[0];
    for (var i = 1; i < indices.length; i++) {
      var k = indices[i];
      var key = prefix * 256 + k;
      if (dict.has(key)) { prefix = dict.get(key); continue; }
      emit(prefix);
      dict.set(key, next++);
      if (next - 1 === (1 << codeSize) && codeSize < 12) codeSize++;
      if (next > 4094) {
        emit(clear);
        dict.clear();
        next = eoi + 1;
        codeSize = minCodeSize + 1;
      }
      prefix = k;
    }
    emit(prefix);
    emit(eoi);
    if (bitLen > 0) out.push(bitBuf & 255);
    return new Uint8Array(out);
  }

  function subBlocks(u8) {
    var out = [];
    for (var i = 0; i < u8.length; i += 255) {
      var chunk = u8.subarray(i, Math.min(i + 255, u8.length));
      out.push(chunk.length);
      for (var j = 0; j < chunk.length; j++) out.push(chunk[j]);
    }
    out.push(0);
    return out;
  }

  /**
   * frames: [{ canvas, ms }] all the same size.
   * loop: null (play once), 0 (forever), or a count.
   * Returns a Blob (image/gif).
   */
  function encodeGIF(frames, loop) {
    var w = frames[0].canvas.width, h = frames[0].canvas.height;
    // Global palette from all frames.
    var samples = [];
    var hasTrans = false;
    frames.forEach(function (f) {
      var d = f.canvas.getContext('2d').getImageData(0, 0, w, h).data;
      var total = w * h;
      var stride = Math.max(1, Math.floor(total / 8000));
      for (var i = 0; i < total; i += stride) {
        var o = i * 4;
        if (d[o + 3] < 128) { hasTrans = true; continue; }
        samples.push([d[o], d[o + 1], d[o + 2]]);
      }
    });
    var maxPal = hasTrans ? 255 : 256;
    var palette = C.medianCut(samples, maxPal);
    // pad palette to a power of two
    var palSize = 2;
    while (palSize < palette.length + (hasTrans ? 1 : 0)) palSize *= 2;
    var minCodeSize = Math.max(2, Math.log2(palSize));
    var transIndex = 0;
    var fullPal = [];
    if (hasTrans) fullPal.push([0, 0, 0]);
    palette.forEach(function (p) { fullPal.push(p); });
    while (fullPal.length < palSize) fullPal.push([0, 0, 0]);

    function nearestIdx(r, g, b) {
      var best = hasTrans ? 1 : 0, bd = Infinity;
      for (var i = hasTrans ? 1 : 0; i < fullPal.length; i++) {
        var p = fullPal[i];
        var dr = r - p[0], dg = g - p[1], db = b - p[2];
        var dist = dr * dr * 3 + dg * dg * 4 + db * db * 2;
        if (dist < bd) { bd = dist; best = i; }
      }
      return best;
    }

    var bytes = [];
    function pushStr(s) { for (var i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i)); }
    function push16(v) { bytes.push(v & 255, (v >> 8) & 255); }
    pushStr('GIF89a');
    push16(w); push16(h);
    bytes.push(0xF0 | (Math.log2(palSize) - 1), 0, 0); // GCT present, bg, aspect
    fullPal.forEach(function (p) { bytes.push(p[0], p[1], p[2]); });
    if (loop !== null && loop !== undefined) {
      bytes.push(0x21, 0xFF, 11);
      pushStr('NETSCAPE2.0');
      bytes.push(3, 1);
      push16(loop);
      bytes.push(0);
    }
    frames.forEach(function (f) {
      var delayCs = Math.max(2, Math.round((f.ms || 100) / 10));
      bytes.push(0x21, 0xF9, 4);
      bytes.push(hasTrans ? 0x09 : 0x08); // disposal 2 (+ transparency flag)
      push16(delayCs);
      bytes.push(transIndex, 0);
      bytes.push(0x2C);
      push16(0); push16(0); push16(w); push16(h);
      bytes.push(0);
      var d = f.canvas.getContext('2d').getImageData(0, 0, w, h).data;
      var indices = new Uint8Array(w * h);
      var cache = {};
      for (var i = 0; i < w * h; i++) {
        var o = i * 4;
        if (d[o + 3] < 128) { indices[i] = transIndex; continue; }
        var key = (d[o] << 16) | (d[o + 1] << 8) | d[o + 2];
        if (cache[key] === undefined) cache[key] = nearestIdx(d[o], d[o + 1], d[o + 2]);
        indices[i] = cache[key];
      }
      bytes.push(minCodeSize);
      var enc = lzwEncode(indices, minCodeSize);
      subBlocks(enc).forEach(function (b) { bytes.push(b); });
    });
    bytes.push(0x3B);
    return new Blob([new Uint8Array(bytes)], { type: 'image/gif' });
  }

  /* ---------------- APNG ---------------- */
  function u32be(n) {
    return new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
  }
  function concatU8(list) {
    var total = list.reduce(function (s, a) { return s + a.length; }, 0);
    var out = new Uint8Array(total);
    var off = 0;
    list.forEach(function (a) { out.set(a, off); off += a.length; });
    return out;
  }
  function chunk(type, data) {
    var typeU8 = new Uint8Array([type.charCodeAt(0), type.charCodeAt(1), type.charCodeAt(2), type.charCodeAt(3)]);
    var body = concatU8([typeU8, data]);
    return concatU8([u32be(data.length), body, u32be(Z.crc32(body))]);
  }
  function parsePNG(u8) {
    var out = { idats: [] };
    var pos = 8;
    var dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    while (pos < u8.length) {
      var len = dv.getUint32(pos);
      var type = String.fromCharCode(u8[pos + 4], u8[pos + 5], u8[pos + 6], u8[pos + 7]);
      var data = u8.subarray(pos + 8, pos + 8 + len);
      if (type === 'IHDR') out.ihdr = data;
      else if (type === 'PLTE') out.plte = data;
      else if (type === 'tRNS') out.trns = data;
      else if (type === 'IDAT') out.idats.push(data);
      pos += 12 + len;
    }
    return out;
  }
  /**
   * frames: [{ png: Uint8Array (full PNG of one frame), ms }] all same size.
   * loop: 0 = forever, n = plays.
   */
  function encodeAPNG(frames, loop, w, h) {
    var parts = [];
    parts.push(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]));
    var first = parsePNG(frames[0].png);
    parts.push(chunk('IHDR', first.ihdr));
    var actl = concatU8([u32be(frames.length), u32be(loop || 0)]);
    parts.push(chunk('acTL', actl));
    if (first.plte) parts.push(chunk('PLTE', first.plte));
    if (first.trns) parts.push(chunk('tRNS', first.trns));
    var seq = 0;
    frames.forEach(function (f, fi) {
      var parsed = fi === 0 ? first : parsePNG(f.png);
      var den = 1000;
      var num = Math.max(1, Math.round(f.ms || 100));
      while (num > 65535) { num >>= 1; den >>= 1; }
      var fctl = concatU8([
        u32be(seq++), u32be(w), u32be(h), u32be(0), u32be(0),
        new Uint8Array([(num >> 8) & 255, num & 255, (den >> 8) & 255, den & 255]),
        new Uint8Array([0, 0]) // dispose NONE, blend SOURCE
      ]);
      parts.push(chunk('fcTL', fctl));
      if (fi === 0) {
        parsed.idats.forEach(function (d) { parts.push(chunk('IDAT', d)); });
      } else {
        parsed.idats.forEach(function (d) {
          parts.push(chunk('fdAT', concatU8([u32be(seq++), d])));
        });
      }
    });
    parts.push(chunk('IEND', new Uint8Array(0)));
    return new Blob([concatU8(parts)], { type: 'image/png' });
  }

  global.PixelExport = { encodeGIF: encodeGIF, encodeAPNG: encodeAPNG };
})(window);
