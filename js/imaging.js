/* Canvas helpers + background removal (border flood fill with an edge
 * barrier, so soft outlines do not leak into same-colored areas inside
 * the art). Pixels are only removed (alpha) or cropped, never repainted. */
(function (global) {
  'use strict';

  function makeCanvas(w, h) {
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }
  function imageToCanvas(img) {
    var c = makeCanvas(img.naturalWidth || img.width, img.naturalHeight || img.height);
    c.getContext('2d').drawImage(img, 0, 0);
    return c;
  }
  function cloneCanvas(src) {
    var c = makeCanvas(src.width, src.height);
    c.getContext('2d').drawImage(src, 0, 0);
    return c;
  }
  function loadImage(blob) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () {
        var c = imageToCanvas(img);
        URL.revokeObjectURL(url);
        resolve(c);
      };
      img.onerror = function (e) { URL.revokeObjectURL(url); reject(e); };
      img.src = url;
    });
  }
  function sampleBackgroundColor(canvas) {
    var ctx = canvas.getContext('2d');
    var w = canvas.width, h = canvas.height;
    var pts = [[0, 0], [w - 6, 0], [0, h - 6], [w - 6, h - 6]];
    var rs = 0, gs = 0, bs = 0, n = 0;
    pts.forEach(function (p) {
      var d = ctx.getImageData(Math.max(0, p[0]), Math.max(0, p[1]),
        Math.min(6, w), Math.min(6, h)).data;
      for (var i = 0; i < d.length; i += 4) {
        if (d[i + 3] > 10) { rs += d[i]; gs += d[i + 1]; bs += d[i + 2]; n++; }
      }
    });
    if (!n) return { r: 255, g: 255, b: 255 };
    return { r: rs / n, g: gs / n, b: bs / n };
  }
  function colorDist(r, g, b, bg) {
    var dr = r - bg.r, dg = g - bg.g, db = b - bg.b;
    return Math.sqrt(dr * dr + dg * dg + db * db);
  }
  function pixDist(d, o1, o2) {
    var dr = d[o1] - d[o2], dg = d[o1 + 1] - d[o2 + 1], db = d[o1 + 2] - d[o2 + 2];
    return Math.sqrt(dr * dr + dg * dg + db * db);
  }
  function removeBackground(canvas, tolerance) {
    var w = canvas.width, h = canvas.height;
    var ctx = canvas.getContext('2d');
    var img = ctx.getImageData(0, 0, w, h);
    var d = img.data;
    var bg = sampleBackgroundColor(canvas);
    var threshold = 12 + (tolerance / 100) * 140;
    var barrier = new Uint8Array(w * h);
    var EDGE = 24;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var idx = y * w + x;
        var o = idx * 4;
        if (d[o + 3] < 10) continue;
        if (colorDist(d[o], d[o + 1], d[o + 2], bg) <= 8) continue;
        if (x + 1 < w && pixDist(d, o, o + 4) > EDGE) { barrier[idx] = 1; barrier[idx + 1] = 1; }
        if (y + 1 < h && pixDist(d, o, o + w * 4) > EDGE) { barrier[idx] = 1; barrier[idx + w] = 1; }
      }
    }
    var visited = new Uint8Array(w * h);
    var stack = [];
    function tryPush(x, y) {
      if (x < 0 || y < 0 || x >= w || y >= h) return;
      var idx = y * w + x;
      if (visited[idx]) return;
      visited[idx] = 1;
      var o = idx * 4;
      if (d[o + 3] < 10 ||
          (!barrier[idx] && colorDist(d[o], d[o + 1], d[o + 2], bg) <= threshold)) stack.push(idx);
    }
    var x, y;
    for (x = 0; x < w; x++) { tryPush(x, 0); tryPush(x, h - 1); }
    for (y = 0; y < h; y++) { tryPush(0, y); tryPush(w - 1, y); }
    while (stack.length) {
      var cur = stack.pop();
      var o2 = cur * 4;
      d[o2 + 3] = 0;
      var cx = cur % w, cy = (cur / w) | 0;
      tryPush(cx + 1, cy); tryPush(cx - 1, cy); tryPush(cx, cy + 1); tryPush(cx, cy - 1);
    }
    ctx.putImageData(img, 0, 0);
    return canvas;
  }
  function contentBounds(canvas, threshold) {
    var w = canvas.width, h = canvas.height;
    var d = canvas.getContext('2d').getImageData(0, 0, w, h).data;
    var minX = w, minY = h, maxX = -1, maxY = -1;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        if (d[(y * w + x) * 4 + 3] >= threshold) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return null;
    return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  }
  function cropCanvas(canvas, rect) {
    var c = makeCanvas(rect.w, rect.h);
    c.getContext('2d').drawImage(canvas, rect.x, rect.y, rect.w, rect.h, 0, 0, rect.w, rect.h);
    return c;
  }
  function trimCanvas(canvas, threshold) {
    var b = contentBounds(canvas, threshold == null ? 8 : threshold);
    if (!b) return canvas;
    if (b.x === 0 && b.y === 0 && b.w === canvas.width && b.h === canvas.height) return canvas;
    return cropCanvas(canvas, b);
  }
  function canvasToBlob(canvas) {
    return new Promise(function (resolve) { canvas.toBlob(resolve, 'image/png'); });
  }
  function canvasToDataURL(canvas) { return canvas.toDataURL('image/png'); }
  function dataURLToCanvas(url) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(imageToCanvas(img)); };
      img.onerror = reject;
      img.src = url;
    });
  }
  function download(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }
  function shareOrDownload(blob, filename, type) {
    var file = new File([blob], filename, { type: type || blob.type || 'application/octet-stream' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      return navigator.share({ files: [file] }).then(function () { return 'shared'; })
        .catch(function () { return 'cancelled'; });
    }
    download(blob, filename);
    return Promise.resolve('downloaded');
  }

  global.PixelImaging = {
    makeCanvas: makeCanvas,
    cloneCanvas: cloneCanvas,
    loadImage: loadImage,
    sampleBackgroundColor: sampleBackgroundColor,
    removeBackground: removeBackground,
    contentBounds: contentBounds,
    cropCanvas: cropCanvas,
    trimCanvas: trimCanvas,
    canvasToBlob: canvasToBlob,
    canvasToDataURL: canvasToDataURL,
    dataURLToCanvas: dataURLToCanvas,
    download: download,
    shareOrDownload: shareOrDownload
  };
})(window);
