/* Pixel-art conversion engine (fully local): downscale, color adjustment,
 * median-cut quantization, dithering, outline pass. */
(function (global) {
  'use strict';
  var I = global.PixelImaging;

  var PRESETS = {
    normal: { label: '通常変換', res: 64, colors: 64, dither: 'fs', outline: 0 },
    bit8: { label: '8bit風', res: 32, colors: 24, dither: 'fs', outline: 1, sat: 15, con: 10 },
    bit16: { label: '16bit風', res: 64, colors: 64, dither: 'fs', outline: 1 },
    bit32: { label: '32bit風', res: 128, colors: 256, dither: 'none', outline: 0 },
    jrpg: { label: '1990年代初期JRPG風', res: 48, colors: 24, dither: 'fs', outline: 2, sat: 10, con: 5 },
    chibi: { label: 'ちびキャラ風', res: 48, colors: 40, dither: 'fs', outline: 1 },
    custom: { label: 'カスタム', res: 64, colors: 64, dither: 'fs', outline: 0 }
  };

  function clamp255(v) { return v < 0 ? 0 : v > 255 ? 255 : v; }

  function adjustColors(canvas, bright, contrast, sat) {
    var ctx = canvas.getContext('2d');
    var img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    var d = img.data;
    var cf = (259 * (contrast + 255)) / (255 * (259 - contrast)); // contrast -100..100 scaled below
    var cFactor = contrast === 0 ? 1 : Math.tan((contrast / 100 + 1) * Math.PI / 4);
    var sF = 1 + sat / 100;
    var bAdd = bright * 2.55;
    for (var i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 8) continue;
      var r = d[i], g = d[i + 1], b = d[i + 2];
      r = clamp255((r - 128) * cFactor + 128 + bAdd);
      g = clamp255((g - 128) * cFactor + 128 + bAdd);
      b = clamp255((b - 128) * cFactor + 128 + bAdd);
      if (sat !== 0) {
        var lum = 0.299 * r + 0.587 * g + 0.114 * b;
        r = clamp255(lum + (r - lum) * sF);
        g = clamp255(lum + (g - lum) * sF);
        b = clamp255(lum + (b - lum) * sF);
      }
      d[i] = r; d[i + 1] = g; d[i + 2] = b;
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  /* Median-cut palette from sampled opaque pixels. */
  function medianCut(samples, maxColors) {
    if (!samples.length) return [];
    function boxStats(box) {
      var minR = 255, minG = 255, minB = 255, maxR = 0, maxG = 0, maxB = 0;
      box.forEach(function (p) {
        if (p[0] < minR) minR = p[0]; if (p[0] > maxR) maxR = p[0];
        if (p[1] < minG) minG = p[1]; if (p[1] > maxG) maxG = p[1];
        if (p[2] < minB) minB = p[2]; if (p[2] > maxB) maxB = p[2];
      });
      return { r: maxR - minR, g: maxG - minG, b: maxB - minB };
    }
    var boxes = [samples.slice()];
    while (boxes.length < maxColors) {
      var bi = -1, bRange = -1, bChan = 0;
      for (var i = 0; i < boxes.length; i++) {
        if (boxes[i].length < 2) continue;
        var st = boxStats(boxes[i]);
        var range = Math.max(st.r, st.g, st.b);
        if (range > bRange) { bRange = range; bi = i; bChan = st.r >= st.g && st.r >= st.b ? 0 : (st.g >= st.b ? 1 : 2); }
      }
      if (bi < 0 || bRange === 0) break;
      var box = boxes.splice(bi, 1)[0];
      box.sort(function (a, b) { return a[bChan] - b[bChan]; });
      var mid = box.length >> 1;
      boxes.push(box.slice(0, mid), box.slice(mid));
    }
    return boxes.map(function (box) {
      var r = 0, g = 0, b = 0;
      box.forEach(function (p) { r += p[0]; g += p[1]; b += p[2]; });
      var n = box.length || 1;
      return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
    });
  }

  function buildPalette(canvas, maxColors) {
    var d = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    var total = canvas.width * canvas.height;
    var stride = Math.max(1, Math.floor(total / 24000));
    var samples = [];
    var exact = {};
    var exactCount = 0;
    for (var i = 0; i < total; i += stride) {
      var o = i * 4;
      if (d[o + 3] < 128) continue;
      var key = (d[o] << 16) | (d[o + 1] << 8) | d[o + 2];
      if (!(key in exact)) { exact[key] = 1; exactCount++; }
      samples.push([d[o], d[o + 1], d[o + 2]]);
    }
    if (exactCount <= maxColors) {
      return Object.keys(exact).map(function (k) {
        var v = Number(k);
        return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
      });
    }
    return medianCut(samples, maxColors);
  }

  var BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  function nearest(palette, cache, r, g, b) {
    var key = (r << 16) | (g << 8) | b;
    var hit = cache[key];
    if (hit) return hit;
    var best = 0, bd = Infinity;
    for (var i = 0; i < palette.length; i++) {
      var p = palette[i];
      var dr = r - p[0], dg = g - p[1], db = b - p[2];
      var dist = dr * dr * 3 + dg * dg * 4 + db * db * 2;
      if (dist < bd) { bd = dist; best = i; }
    }
    var res = palette[best];
    cache[key] = res;
    return res;
  }

  function quantize(canvas, palette, dither) {
    var w = canvas.width, h = canvas.height;
    var ctx = canvas.getContext('2d');
    var img = ctx.getImageData(0, 0, w, h);
    var d = img.data;
    var cache = {};
    var x, y, o;
    if (dither === 'fs') {
      var buf = new Float32Array(w * h * 3);
      for (var i = 0; i < w * h; i++) {
        if (d[i * 4 + 3] >= 128) { buf[i * 3] = d[i * 4]; buf[i * 3 + 1] = d[i * 4 + 1]; buf[i * 3 + 2] = d[i * 4 + 2]; }
      }
      for (y = 0; y < h; y++) {
        for (x = 0; x < w; x++) {
          var idx = y * w + x; o = idx * 4;
          if (d[o + 3] < 128) { d[o + 3] = 0; continue; }
          var r = buf[idx * 3], g = buf[idx * 3 + 1], b = buf[idx * 3 + 2];
          var c = nearest(palette, cache, clamp255(Math.round(r)), clamp255(Math.round(g)), clamp255(Math.round(b)));
          d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = 255;
          var er = r - c[0], eg = g - c[1], eb = b - c[2];
          function spread(nx, ny, f) {
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) return;
            var n = (ny * w + nx) * 3;
            buf[n] += er * f; buf[n + 1] += eg * f; buf[n + 2] += eb * f;
          }
          spread(x + 1, y, 7 / 16); spread(x - 1, y + 1, 3 / 16);
          spread(x, y + 1, 5 / 16); spread(x + 1, y + 1, 1 / 16);
        }
      }
    } else {
      for (y = 0; y < h; y++) {
        for (x = 0; x < w; x++) {
          o = (y * w + x) * 4;
          if (d[o + 3] < 128) { d[o + 3] = 0; continue; }
          var r2 = d[o], g2 = d[o + 1], b2 = d[o + 2];
          if (dither === 'bayer') {
            var t = (BAYER[(y & 3) * 4 + (x & 3)] / 16 - 0.5) * 32;
            r2 = clamp255(r2 + t); g2 = clamp255(g2 + t); b2 = clamp255(b2 + t);
          }
          var c2 = nearest(palette, cache, r2, g2, b2);
          d[o] = c2[0]; d[o + 1] = c2[1]; d[o + 2] = c2[2]; d[o + 3] = 255;
        }
      }
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  function outlinePass(canvas, strength) {
    if (!strength) return canvas;
    var w = canvas.width, h = canvas.height;
    var ctx = canvas.getContext('2d');
    var img = ctx.getImageData(0, 0, w, h);
    var d = img.data;
    var src = new Uint8ClampedArray(d);
    var f = strength === 1 ? 0.55 : 0.3;
    var lf = strength === 1 ? 0.68 : 0.45;
    function lum(o) { return 0.299 * src[o] + 0.587 * src[o + 1] + 0.114 * src[o + 2]; }
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var o = (y * w + x) * 4;
        if (src[o + 3] < 128) continue;
        var edge = false;
        if (x === 0 || src[o - 4 + 3] < 128) edge = true;
        if (x === w - 1 || src[o + 4 + 3] < 128) edge = true;
        if (y === 0 || src[o - w * 4 + 3] < 128) edge = true;
        if (y === h - 1 || src[o + w * 4 + 3] < 128) edge = true;
        if (edge) { d[o] *= f; d[o + 1] *= f; d[o + 2] *= f; continue; }
        // luminance edge against an opaque neighbor (hair/face, face/suit, eyes)
        var L = lum(o), le = false;
        if (x > 0 && src[o - 4 + 3] >= 128 && Math.abs(L - lum(o - 4)) >= 70) le = true;
        if (x < w - 1 && src[o + 4 + 3] >= 128 && Math.abs(L - lum(o + 4)) >= 70) le = true;
        if (y > 0 && src[o - w * 4 + 3] >= 128 && Math.abs(L - lum(o - w * 4)) >= 70) le = true;
        if (y < h - 1 && src[o + w * 4 + 3] >= 128 && Math.abs(L - lum(o + w * 4)) >= 70) le = true;
        if (le) { d[o] *= lf; d[o + 1] *= lf; d[o + 2] *= lf; }
      }
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  }

  /** Unsharp mask on luminance at full resolution: strengthens thin dark
   *  features (eyes, lashes, line art) so they survive downscaling. */
  function unsharp(canvas, k) {
    var w = canvas.width, h = canvas.height;
    if (w < 8 || h < 8) return;
    var small = I.makeCanvas(Math.max(1, w >> 2), Math.max(1, h >> 2));
    var sx = small.getContext('2d');
    sx.imageSmoothingEnabled = true;
    sx.drawImage(canvas, 0, 0, small.width, small.height);
    var blur = I.makeCanvas(w, h);
    var bx = blur.getContext('2d');
    bx.imageSmoothingEnabled = true;
    bx.imageSmoothingQuality = 'high';
    bx.drawImage(small, 0, 0, w, h);
    var ctx = canvas.getContext('2d');
    var img = ctx.getImageData(0, 0, w, h);
    var d = img.data;
    var bd = blur.getContext('2d').getImageData(0, 0, w, h).data;
    for (var i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 128) continue;
      var lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      var bl = 0.299 * bd[i] + 0.587 * bd[i + 1] + 0.114 * bd[i + 2];
      if (lum <= 0) continue;
      var ratio = (lum + (lum - bl) * k) / lum;
      d[i] *= ratio; d[i + 1] *= ratio; d[i + 2] *= ratio;
    }
    ctx.putImageData(img, 0, 0);
  }

  /** Pixel-scale local contrast: pulls each pixel away from the average of
   *  its 4 neighbors, so surviving feature dots stay distinct. */
  function pixelContrast(canvas, k) {
    var w = canvas.width, h = canvas.height;
    var ctx = canvas.getContext('2d');
    var img = ctx.getImageData(0, 0, w, h);
    var d = img.data;
    var src = new Uint8ClampedArray(d);
    function lum(o) { return 0.299 * src[o] + 0.587 * src[o + 1] + 0.114 * src[o + 2]; }
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var o = (y * w + x) * 4;
        if (src[o + 3] < 128) continue;
        var sum = 0, n = 0;
        if (x > 0 && src[o - 4 + 3] >= 128) { sum += lum(o - 4); n++; }
        if (x < w - 1 && src[o + 4 + 3] >= 128) { sum += lum(o + 4); n++; }
        if (y > 0 && src[o - w * 4 + 3] >= 128) { sum += lum(o - w * 4); n++; }
        if (y < h - 1 && src[o + w * 4 + 3] >= 128) { sum += lum(o + w * 4); n++; }
        if (!n) continue;
        var L = lum(o);
        if (L <= 0) continue;
        var ratio = (L + (L - sum / n) * k) / L;
        d[o] *= ratio; d[o + 1] *= ratio; d[o + 2] *= ratio;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  /**
   * Area-average downscale with optional feature preservation: each output
   * pixel blends its box average with a dark-percentile sample of the same
   * box, so thin dark features (eyes, lashes, outlines) survive instead of
   * averaging away into the surrounding skin/background.
   */
  function downscaleArea(src, targetH, exactW, exactH, detailW) {
    var tw, th;
    if (exactW && exactH) { tw = exactW; th = exactH; }
    else {
      th = targetH;
      tw = Math.max(1, Math.round(src.width * (targetH / src.height)));
    }
    var sw = src.width, sh = src.height;
    var sd = src.getContext('2d').getImageData(0, 0, sw, sh).data;
    var out = I.makeCanvas(tw, th);
    var ox = out.getContext('2d');
    var img = ox.createImageData(tw, th);
    var od = img.data;
    var w = detailW || 0;
    for (var y = 0; y < th; y++) {
      var sy0 = Math.floor(y * sh / th), sy1 = Math.max(sy0 + 1, Math.floor((y + 1) * sh / th));
      for (var x = 0; x < tw; x++) {
        var sx0 = Math.floor(x * sw / tw), sx1 = Math.max(sx0 + 1, Math.floor((x + 1) * sw / tw));
        var rSum = 0, gSum = 0, bSum = 0, aSum = 0, n = 0;
        var lums = [];
        for (var sy = sy0; sy < sy1; sy++) {
          for (var sx = sx0; sx < sx1; sx++) {
            var o = (sy * sw + sx) * 4;
            var a = sd[o + 3];
            if (a < 16) continue;
            rSum += sd[o] * a; gSum += sd[o + 1] * a; bSum += sd[o + 2] * a; aSum += a; n++;
            if (w > 0) lums.push(0.299 * sd[o] + 0.587 * sd[o + 1] + 0.114 * sd[o + 2], sx, sy);
          }
        }
        var oo = (y * tw + x) * 4;
        if (!n || aSum === 0) { od[oo + 3] = 0; continue; }
        var r = rSum / aSum, g = gSum / aSum, b = bSum / aSum;
        if (w > 0 && lums.length >= 3) {
          // average the darkest fifth of the box's samples: thin dark
          // features (eye crescents, lashes) form clusters there, while a
          // single darkest sample would be noise-prone.
          var triples = [];
          for (var i = 0; i < lums.length; i += 3) triples.push([lums[i], lums[i + 1], lums[i + 2]]);
          triples.sort(function (p, q) { return p[0] - q[0]; });
          var take = Math.max(1, Math.floor(triples.length * 0.2));
          var dr = 0, dg = 0, db = 0;
          for (var t = 0; t < take; t++) {
            var po = (triples[t][2] * sw + triples[t][1]) * 4;
            dr += sd[po]; dg += sd[po + 1]; db += sd[po + 2];
          }
          r = r * (1 - w) + (dr / take) * w;
          g = g * (1 - w) + (dg / take) * w;
          b = b * (1 - w) + (db / take) * w;
        }
        od[oo] = r; od[oo + 1] = g; od[oo + 2] = b;
        od[oo + 3] = aSum / n;
      }
    }
    ox.putImageData(img, 0, 0);
    return out;
  }

  function downscaleTo(src, targetH, exactW, exactH) {
    var tw, th;
    if (exactW && exactH) { tw = exactW; th = exactH; }
    else {
      th = targetH;
      tw = Math.max(1, Math.round(src.width * (targetH / src.height)));
    }
    var cur = src;
    // halve in steps for cleaner averages, then final draw
    while (cur.width > tw * 2 && cur.height > th * 2) {
      var half = I.makeCanvas(Math.max(1, cur.width >> 1), Math.max(1, cur.height >> 1));
      var hx = half.getContext('2d');
      hx.imageSmoothingEnabled = true;
      hx.drawImage(cur, 0, 0, half.width, half.height);
      cur = half;
    }
    var out = I.makeCanvas(tw, th);
    var ox = out.getContext('2d');
    ox.imageSmoothingEnabled = true;
    ox.imageSmoothingQuality = 'high';
    ox.drawImage(cur, 0, 0, tw, th);
    return out;
  }

  function toHex(c) {
    return '#' + [c[0], c[1], c[2]].map(function (v) {
      return Math.round(v).toString(16).padStart(2, '0');
    }).join('');
  }

  /**
   * opts: { res, exactW, exactH, colors, dither, outline, bright, contrast, sat }
   * Returns { canvas, palette: ['#rrggbb', ...] }.
   */
  function convert(src, opts) {
    var work = I.cloneCanvas(src);
    if (opts.bright || opts.contrast || opts.sat) {
      adjustColors(work, opts.bright || 0, opts.contrast || 0, opts.sat || 0);
    }
    if (opts.detail) unsharp(work, 0.6);
    var small = downscaleArea(work, opts.res || 64, opts.exactW || 0, opts.exactH || 0, opts.detail ? 0.5 : 0);
    if (opts.detail) pixelContrast(small, 0.7);
    var palette = buildPalette(small, Math.max(2, opts.colors || 64));
    quantize(small, palette, opts.dither || 'none');
    outlinePass(small, opts.outline || 0);
    return { canvas: small, palette: palette.map(toHex) };
  }

  function paletteFromCanvas(canvas, max) {
    return buildPalette(canvas, max || 256).map(toHex);
  }

  global.PixelConvert = {
    PRESETS: PRESETS,
    convert: convert,
    adjustColors: adjustColors,
    buildPalette: buildPalette,
    medianCut: medianCut,
    quantize: quantize,
    paletteFromCanvas: paletteFromCanvas,
    toHex: toHex
  };
})(window);
