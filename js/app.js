/* Pixel Studio — main controller. All processing is local. */
(function () {
  'use strict';
  var I = window.PixelImaging;
  var C = window.PixelConvert;
  var X = window.PixelExport;
  var DB = window.PixelDB;
  var Z = window.PixelZip;

  function $(id) { return document.getElementById(id); }
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(t._timer);
    t._timer = setTimeout(function () { t.hidden = true; }, 2400);
  }
  function uid() { return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function hexToRgb(hex) {
    var v = parseInt(hex.slice(1), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }

  /* ---------------- state ---------------- */
  var S = {
    project: null,
    refCv: null,        // working canvas: reference image (<=1024px)
    resultCv: null,     // last conversion result
    currentFrame: 0,
    playing: false,
    playDir: 1,
    brushMode: null,    // null | 'erase' | 'restore'
    editIndex: 0,
    undoStack: [],
    redoStack: [],
    frameCache: new Map()
  };

  function defaultGen() {
    return {
      style: 'bit16', res: 64, resCustom: 64, colors: 64, dither: 'fs',
      outline: 1, detail: 1, bright: 0, sat: 0, con: 0, bgMode: 'transparent', bgColor: '#ffffff'
    };
  }
  function newProjectObj(name) {
    return {
      app: 'pixel-studio', version: 1,
      id: uid(), name: name || '無題プロジェクト',
      createdAt: Date.now(), updatedAt: Date.now(),
      ref: null, char: null,
      gen: defaultGen(),
      frames: [], frameSize: { w: 64, h: 64 },
      palette: [], animMode: 'loop', sheetCols: 4
    };
  }

  var saveTimer = null;
  function save() {
    if (!S.project) return;
    syncProjectImages();
    S.project.updatedAt = Date.now();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      DB.put(S.project).catch(function () { toast('保存に失敗しました'); });
    }, 350);
  }
  function syncProjectImages() {
    if (!S.project) return;
    if (S.refCv) S.project.ref = I.canvasToDataURL(S.refCv);
    var cc = $('charCanvas');
    if (cc && cc.width > 0 && S.refCv) S.project.char = I.canvasToDataURL(cc);
  }

  /* ---------------- views ---------------- */
  function showView(id) {
    ['viewHome', 'viewGen', 'viewAnim', 'viewSheet', 'viewEdit', 'viewSettings'].forEach(function (v) {
      $(v).hidden = v !== id;
    });
    document.querySelectorAll('.tabbar .tab').forEach(function (t) {
      t.classList.toggle('active', t.dataset.view === id);
    });
    if (id === 'viewHome') renderHome();
    if (id === 'viewAnim') { renderFrameStrip(); drawAnimFrame(); }
    if (id === 'viewSheet') renderSheet();
    if (id === 'viewEdit') { syncEditFrameSel(); loadEditFrame(S.editIndex); }
    stopPlaying();
    window.scrollTo(0, 0);
  }

  function requireProject() {
    if (S.project) return true;
    toast('まずプロジェクトを作成してください');
    showView('viewHome');
    return false;
  }

  /* ---------------- home / projects ---------------- */
  function renderHome() {
    DB.all().then(function (list) {
      var wrap = $('projectList');
      wrap.innerHTML = '';
      $('noProjects').hidden = list.length > 0;
      list.forEach(function (p) {
        var item = document.createElement('div');
        item.className = 'project-item';
        var img = document.createElement('img');
        img.alt = '';
        img.src = (p.frames && p.frames[0] && p.frames[0].img) || p.char || p.ref || 'icons/IMG_0980.png';
        var meta = document.createElement('div');
        meta.className = 'meta';
        var b = document.createElement('b');
        b.textContent = p.name;
        var sub = document.createElement('span');
        sub.className = 'muted small';
        sub.textContent = new Date(p.updatedAt).toLocaleString('ja-JP') +
          ' / フレーム ' + (p.frames ? p.frames.length : 0);
        meta.appendChild(b); meta.appendChild(sub);
        var ops = document.createElement('div');
        ops.className = 'ops';
        function mkBtn(label, fn, cls) {
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'btn small' + (cls ? ' ' + cls : '');
          btn.textContent = label;
          btn.addEventListener('click', function () { fn(); });
          return btn;
        }
        ops.appendChild(mkBtn('開く', function () { openProject(p.id); }, 'primary'));
        ops.appendChild(mkBtn('名前変更', function () {
          var name = prompt('プロジェクト名', p.name);
          if (name && name.trim()) { p.name = name.trim(); p.updatedAt = Date.now(); DB.put(p).then(renderHome); }
        }));
        ops.appendChild(mkBtn('複製', function () {
          var copy = JSON.parse(JSON.stringify(p));
          copy.id = uid();
          copy.name = p.name + ' のコピー';
          copy.updatedAt = Date.now();
          DB.put(copy).then(renderHome);
          toast('複製しました');
        }));
        ops.appendChild(mkBtn('バックアップ', function () {
          var blob = new Blob([JSON.stringify(p)], { type: 'application/json' });
          I.download(blob, p.name.replace(/[\\/:*?"<>|]/g, '') + '.pixelproj.json');
        }));
        ops.appendChild(mkBtn('削除', function () {
          if (!confirm('「' + p.name + '」を削除しますか？')) return;
          DB.remove(p.id).then(function () {
            if (S.project && S.project.id === p.id) { S.project = null; updateProjectLabel(); }
            renderHome();
          });
        }, 'danger'));
        item.appendChild(img); item.appendChild(meta); item.appendChild(ops);
        wrap.appendChild(item);
      });
    });
  }

  function updateProjectLabel() {
    $('projectNameLabel').textContent = S.project ? S.project.name : 'プロジェクト未選択';
  }

  function openProject(id) {
    DB.get(id).then(function (p) {
      if (!p) { toast('プロジェクトが見つかりません'); return; }
      S.project = p;
      S.frameCache.clear();
      S.currentFrame = 0;
      S.editIndex = 0;
      updateProjectLabel();
      applyGenToUI();
      restoreImages().then(function () {
        showView('viewGen');
        toast('「' + p.name + '」を開きました');
      });
    });
  }

  function restoreImages() {
    var p = S.project;
    S.refCv = null;
    S.resultCv = null;
    $('refCanvas').width = 0;
    $('charCanvas').width = 0;
    if (!p || !p.ref) return Promise.resolve();
    return I.dataURLToCanvas(p.ref).then(function (cv) {
      S.refCv = cv;
      drawRef();
      if (p.char) {
        return I.dataURLToCanvas(p.char).then(function (cc) {
          var disp = $('charCanvas');
          disp.width = cc.width; disp.height = cc.height;
          disp.getContext('2d').drawImage(cc, 0, 0);
        });
      }
      var disp = $('charCanvas');
      disp.width = cv.width; disp.height = cv.height;
      disp.getContext('2d').drawImage(cv, 0, 0);
    });
  }

  /* ---------------- generate view ---------------- */
  function drawRef() {
    if (!S.refCv) return;
    var disp = $('refCanvas');
    disp.width = S.refCv.width; disp.height = S.refCv.height;
    disp.getContext('2d').drawImage(S.refCv, 0, 0);
  }
  function setChar(cv) {
    var disp = $('charCanvas');
    disp.width = cv.width; disp.height = cv.height;
    disp.getContext('2d').drawImage(cv, 0, 0);
    save();
  }
  function charWorking() {
    var disp = $('charCanvas');
    if (!disp.width) return null;
    return disp; // the display canvas IS the working canvas
  }

  function loadRefFile(file) {
    if (!file) return;
    I.loadImage(file).then(function (cv) {
      var max = 1024;
      if (cv.width > max || cv.height > max) {
        var s = max / Math.max(cv.width, cv.height);
        var small = I.makeCanvas(Math.round(cv.width * s), Math.round(cv.height * s));
        small.getContext('2d').drawImage(cv, 0, 0, small.width, small.height);
        cv = small;
      }
      S.refCv = cv;
      drawRef();
      setChar(I.cloneCanvas(cv));
      toast('参照画像を読み込みました');
    }).catch(function () { toast('画像を読み込めませんでした'); });
  }

  function applyGenToUI() {
    var g = S.project ? S.project.gen : defaultGen();
    $('genStyle').value = g.style;
    var presetRes = [16, 32, 48, 64, 96, 128, 256];
    if (presetRes.indexOf(g.res) >= 0) { $('genRes').value = String(g.res); $('genResCustomWrap').hidden = true; }
    else { $('genRes').value = 'custom'; $('genResCustomWrap').hidden = false; $('genResCustom').value = g.res; }
    $('genColors').value = g.colors;
    $('genColorsVal').textContent = g.colors;
    $('genDither').value = g.dither;
    $('genOutline').value = String(g.outline);
    $('genDetail').checked = g.detail === undefined ? true : !!g.detail;
    $('genBright').value = g.bright; $('genBrightVal').textContent = g.bright;
    $('genSat').value = g.sat; $('genSatVal').textContent = g.sat;
    $('genCon').value = g.con; $('genConVal').textContent = g.con;
    $('genBgMode').value = g.bgMode;
    $('genBgColor').value = g.bgColor;
    $('genBgColorWrap').hidden = g.bgMode !== 'color';
    $('animMode').value = S.project ? S.project.animMode : 'loop';
    $('sheetCols').value = S.project ? S.project.sheetCols : 4;
  }
  function readGenFromUI() {
    var res = $('genRes').value === 'custom'
      ? Math.max(4, Math.min(512, Number($('genResCustom').value) || 64))
      : Number($('genRes').value);
    return {
      style: $('genStyle').value, res: res, resCustom: res,
      colors: Number($('genColors').value), dither: $('genDither').value,
      outline: Number($('genOutline').value),
      detail: $('genDetail').checked ? 1 : 0,
      bright: Number($('genBright').value), sat: Number($('genSat').value),
      con: Number($('genCon').value),
      bgMode: $('genBgMode').value, bgColor: $('genBgColor').value
    };
  }

  function doConvert() {
    if (!requireProject()) return;
    var src = charWorking();
    if (!src || !S.refCv) { toast('先に参照画像を読み込んでください'); return; }
    var g = readGenFromUI();
    S.project.gen = g;
    var work = I.cloneCanvas(src);
    if (g.bgMode === 'color') {
      var flat = I.makeCanvas(work.width, work.height);
      var fx = flat.getContext('2d');
      fx.fillStyle = g.bgColor;
      fx.fillRect(0, 0, flat.width, flat.height);
      fx.drawImage(work, 0, 0);
      work = flat;
    }
    var out = C.convert(work, {
      res: g.res, colors: g.colors, dither: g.dither, outline: g.outline,
      detail: g.detail, bright: g.bright, sat: g.sat, contrast: g.con
    });
    S.resultCv = out.canvas;
    var disp = $('resultCanvas');
    disp.width = out.canvas.width; disp.height = out.canvas.height;
    disp.getContext('2d').drawImage(out.canvas, 0, 0);
    fitDisplay(disp, 264);
    if (S.project.palette.length === 0) S.project.palette = out.palette.slice(0, 64);
    renderPaletteRow($('resultPalette'), out.palette, null);
    save();
    toast('ドット絵を生成しました（' + out.canvas.width + '×' + out.canvas.height + '）');
  }

  /** Display a small pixel canvas enlarged (integer zoom, nearest neighbor). */
  function fitDisplay(cv, target) {
    if (!cv || !cv.width) return;
    var m = Math.max(cv.width, cv.height);
    var zoom = Math.max(1, Math.floor(target / m));
    cv.style.width = (cv.width * zoom) + 'px';
    cv.style.height = (cv.height * zoom) + 'px';
  }

  function renderPaletteRow(wrap, colors, onPick) {
    wrap.innerHTML = '';
    colors.forEach(function (hex) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch';
      b.style.background = hex;
      b.title = hex;
      if (onPick) b.addEventListener('click', function () { onPick(hex, b); });
      wrap.appendChild(b);
    });
  }

  /* char canvas brush (erase / restore) */
  function bindCharBrush() {
    var disp = $('charCanvas');
    var drawing = false;
    function pos(e) {
      var r = disp.getBoundingClientRect();
      return {
        x: (e.clientX - r.left) * disp.width / r.width,
        y: (e.clientY - r.top) * disp.height / r.height
      };
    }
    function paint(e) {
      if (!S.brushMode || !S.refCv) return;
      var p = pos(e);
      var size = Number($('brushSize').value);
      var scale = disp.width / disp.getBoundingClientRect().width;
      var rad = size * scale / 2;
      var ctx = disp.getContext('2d');
      ctx.save();
      if (S.brushMode === 'erase') {
        ctx.globalCompositeOperation = 'destination-out';
        ctx.beginPath(); ctx.arc(p.x, p.y, rad, 0, 7); ctx.fill();
      } else {
        ctx.beginPath(); ctx.arc(p.x, p.y, rad, 0, 7); ctx.clip();
        ctx.drawImage(S.refCv, 0, 0, disp.width, disp.height);
      }
      ctx.restore();
    }
    disp.addEventListener('pointerdown', function (e) {
      if (!S.brushMode) return;
      drawing = true;
      disp.setPointerCapture(e.pointerId);
      paint(e);
    });
    disp.addEventListener('pointermove', function (e) { if (drawing) paint(e); });
    disp.addEventListener('pointerup', function () {
      if (drawing) { drawing = false; save(); }
    });
  }

  /* ---------------- frames ---------------- */
  S.frameCvs = [];
  function syncFrames() {
    if (!S.project) return;
    S.project.frames = S.frameCvs.map(function (cv, i) {
      var old = (S.project.frames && S.project.frames[i]) || {};
      return {
        img: I.canvasToDataURL(cv),
        ms: old.ms || 120, dx: old.dx || 0, dy: old.dy || 0
      };
    });
  }
  var __syncImages = syncProjectImages;
  syncProjectImages = function () { __syncImages(); syncFrames(); };

  function loadFramesFromProject() {
    var p = S.project;
    S.frameCvs = [];
    if (!p || !p.frames || !p.frames.length) return Promise.resolve();
    return Promise.all(p.frames.map(function (f) { return I.dataURLToCanvas(f.img); }))
      .then(function (cvs) { S.frameCvs = cvs; });
  }
  var __openProject = openProject;
  openProject = function (id) {
    DB.get(id).then(function (p) {
      if (!p) { toast('プロジェクトが見つかりません'); return; }
      S.project = p;
      S.frameCache.clear();
      S.currentFrame = 0;
      S.editIndex = 0;
      updateProjectLabel();
      applyGenToUI();
      Promise.all([restoreImages(), loadFramesFromProject()]).then(function () {
        showView('viewGen');
        toast('「' + p.name + '」を開きました');
      });
    });
  };

  function frameMeta(i) {
    return (S.project.frames && S.project.frames[i]) || { ms: 120, dx: 0, dy: 0 };
  }
  function setFrameMeta(i, patch) {
    if (!S.project.frames) S.project.frames = [];
    var m = frameMeta(i);
    S.project.frames[i] = { img: m.img || '', ms: patch.ms != null ? patch.ms : m.ms, dx: patch.dx != null ? patch.dx : m.dx, dy: patch.dy != null ? patch.dy : m.dy };
  }
  /** Compose frame i onto a frameSize canvas (bottom-center anchor + offset). */
  function renderFrameCanvas(i, scale) {
    scale = scale || 1;
    var fs = S.project.frameSize;
    var W = fs.w * scale, H = fs.h * scale;
    var out = I.makeCanvas(W, H);
    var cv = S.frameCvs[i];
    if (!cv) return out;
    var ctx = out.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    var m = frameMeta(i);
    var dw = cv.width * scale, dh = cv.height * scale;
    var x = Math.round((W - dw) / 2 + (m.dx || 0) * scale);
    var y = Math.round(H - dh + (m.dy || 0) * scale);
    ctx.drawImage(cv, x, y, dw, dh);
    return out;
  }

  function renderFrameStrip() {
    var strip = $('frameStrip');
    strip.innerHTML = '';
    S.frameCvs.forEach(function (cv, i) {
      var d = document.createElement('div');
      d.className = 'frame-thumb' + (i === S.currentFrame ? ' active' : '');
      var holder = document.createElement('div');
      holder.className = 'checker';
      var thumb = renderFrameCanvas(i, 1);
      holder.appendChild(thumb);
      var label = document.createElement('span');
      label.textContent = (i + 1) + ' · ' + frameMeta(i).ms + 'ms';
      d.appendChild(holder); d.appendChild(label);
      d.addEventListener('click', function () {
        S.currentFrame = i;
        renderFrameStrip();
        drawAnimFrame();
      });
      strip.appendChild(d);
    });
    var m = frameMeta(S.currentFrame);
    $('frameMs').value = m.ms;
    $('frameDx').value = m.dx || 0;
    $('frameDy').value = m.dy || 0;
    $('frameIndicator').textContent =
      S.frameCvs.length ? (S.currentFrame + 1) + ' / ' + S.frameCvs.length : '0 / 0';
  }

  /* ---------------- animation player ---------------- */
  var rafId = null, lastStamp = 0, accum = 0;
  function drawAnimFrame() {
    var cv = $('animCanvas');
    var ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, cv.width, cv.height);
    if (!S.project || !S.frameCvs.length) return;
    var fs = S.project.frameSize;
    var zoom = Math.min(cv.width / fs.w, cv.height / fs.h);
    var dw = fs.w * zoom, dh = fs.h * zoom;
    var ox = (cv.width - dw) / 2, oy = (cv.height - dh) / 2;
    function drawOne(i, alpha) {
      if (i < 0 || i >= S.frameCvs.length) return;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(renderFrameCanvas(i, 1), ox, oy, dw, dh);
      ctx.restore();
    }
    if ($('onionChk').checked && !S.playing) {
      drawOne(S.currentFrame - 1, 0.3);
      drawOne(S.currentFrame + 1, 0.3);
    }
    drawOne(S.currentFrame, 1);
    $('frameIndicator').textContent = (S.currentFrame + 1) + ' / ' + S.frameCvs.length;
  }
  function playerTick(ts) {
    if (!S.playing) return;
    if (!lastStamp) lastStamp = ts;
    accum += ts - lastStamp;
    lastStamp = ts;
    var ms = frameMeta(S.currentFrame).ms || 120;
    if (accum >= ms) {
      accum = 0;
      var n = S.frameCvs.length;
      var next = S.currentFrame + S.playDir;
      var mode = S.project.animMode;
      if (mode === 'pingpong') {
        if (next >= n) { S.playDir = -1; next = n - 2; }
        if (next < 0) { S.playDir = 1; next = 1; }
        if (next < 0 || next >= n) next = 0;
      } else if (mode === 'once') {
        if (next >= n) { setPlaying(false); return; }
      } else {
        next = ((next % n) + n) % n;
      }
      S.currentFrame = Math.max(0, Math.min(n - 1, next));
      renderFrameStrip();
      drawAnimFrame();
    }
    rafId = requestAnimationFrame(playerTick);
  }
  function setPlaying(v) {
    if (v && (!S.project || !S.frameCvs.length)) { toast('フレームがありません'); return; }
    S.playing = v;
    S.playDir = 1;
    lastStamp = 0; accum = 0;
    $('playBtn').textContent = v ? '⏸ 一時停止' : '▶ 再生';
    if (v) rafId = requestAnimationFrame(playerTick);
    else if (rafId) cancelAnimationFrame(rafId);
    drawAnimFrame();
  }
  function stopPlaying() { if (S.playing) setPlaying(false); }

  /* ---------------- simple animation presets ---------------- */
  function transformFrame(base, W, H, tr) {
    var out = I.makeCanvas(W, H);
    var ctx = out.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.translate(W / 2 + (tr.dx || 0), H + (tr.dy || 0));
    if (tr.rot) ctx.rotate(tr.rot);
    ctx.scale(tr.sx || 1, tr.sy || 1);
    ctx.drawImage(base, -W / 2, -H, W, H);
    return out;
  }
  function presetTransform(kind, p, W, H) {
    var s = Math.sin(p * Math.PI * 2);
    switch (kind) {
      case 'idle': return { dy: -s * H * 0.02, sy: 1 + s * 0.01 };
      case 'breath': return { sy: 1 + 0.03 * s };
      case 'walk': return { dy: -Math.abs(Math.sin(p * Math.PI * 2)) * H * 0.06, rot: s * 0.045 };
      case 'run': return { dy: -Math.abs(Math.sin(p * Math.PI * 4)) * H * 0.09, rot: 0.05 + s * 0.03 };
      case 'jump': {
        var dy = -Math.sin(p * Math.PI) * H * 0.3;
        var sy = p < 0.14 ? 0.88 : (p > 0.86 ? 0.9 : 1.03);
        return { dy: dy, sy: sy };
      }
      case 'wave': return { rot: Math.sin(p * Math.PI * 4) * 0.1 };
      case 'sleep': return { rot: 0.07 * s, dy: s * H * 0.012 };
      case 'joy': return { dy: -Math.abs(Math.sin(p * Math.PI * 4)) * H * 0.11, sy: 1 + Math.abs(Math.sin(p * Math.PI * 4)) * 0.03 };
      case 'angry': return { dx: Math.sin(p * Math.PI * 8) * W * 0.02 };
      case 'cry': return { dy: H * 0.02 + Math.sin(p * Math.PI * 6) * H * 0.008, rot: Math.sin(p * Math.PI * 6) * 0.02 };
      case 'shy': return { rot: s * 0.05, dx: s * W * 0.012, dy: H * 0.01 };
      case 'dance': return { dy: -Math.abs(Math.sin(p * Math.PI * 4)) * H * 0.05, rot: s * 0.12, dx: s * W * 0.03 };
      default: return { dy: -s * H * 0.02, rot: s * 0.03 };
    }
  }
  function generatePreset() {
    if (!requireProject()) return;
    var base = S.frameCvs[0] || S.resultCv;
    if (!base) { toast('先にドット絵を生成してください'); return; }
    if (S.frameCvs.length > 1 && !confirm('現在のフレームを、プリセットのアニメーションで置き換えますか？')) return;
    var kind = $('presetSel').value;
    var n = Math.max(2, Math.min(24, Number($('presetFrames').value) || 8));
    var fs = S.frameCvs.length ? S.project.frameSize : { w: base.width, h: base.height };
    S.project.frameSize = fs;
    // base fitted into frameSize, bottom-center
    var baseFrame = I.makeCanvas(fs.w, fs.h);
    var bx = baseFrame.getContext('2d');
    bx.imageSmoothingEnabled = false;
    bx.drawImage(base, Math.round((fs.w - base.width) / 2), fs.h - base.height);
    var ms = Math.round(1000 / (Number($('animFps').value) || 8));
    var frames = [];
    for (var k = 0; k < n; k++) {
      frames.push(transformFrame(baseFrame, fs.w, fs.h, presetTransform(kind, k / n, fs.w, fs.h)));
    }
    S.frameCvs = frames;
    S.project.frames = frames.map(function () { return { img: '', ms: ms, dx: 0, dy: 0 }; });
    S.currentFrame = 0;
    syncFrames();
    save();
    renderFrameStrip();
    drawAnimFrame();
    toast('簡易アニメーションを生成しました');
  }

  function importFrameFiles(files) {
    if (!requireProject()) return;
    var list = Array.prototype.slice.call(files || []);
    if (!list.length) return;
    Promise.all(list.map(function (f) { return I.loadImage(f); })).then(function (cvs) {
      var ms = Math.round(1000 / (Number($('animFps').value) || 8));
      cvs.forEach(function (cv) {
        if (!S.frameCvs.length && S.project.frames.length === 0) {
          S.project.frameSize = { w: Math.min(512, cv.width), h: Math.min(512, cv.height) };
        }
        var fs = S.project.frameSize;
        var placed = cv;
        if (cv.width > fs.w || cv.height > fs.h) {
          placed = I.makeCanvas(fs.w, fs.h);
          var s = Math.min(fs.w / cv.width, fs.h / cv.height);
          var ctx = placed.getContext('2d');
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(cv, Math.round((fs.w - cv.width * s) / 2), Math.round(fs.h - cv.height * s), cv.width * s, cv.height * s);
        }
        S.frameCvs.push(placed);
        S.project.frames.push({ img: '', ms: ms, dx: 0, dy: 0 });
      });
      syncFrames();
      save();
      renderFrameStrip();
      drawAnimFrame();
      toast(cvs.length + '枚のフレームを取り込みました');
    }).catch(function () { toast('取り込めない画像がありました'); });
  }

  /* ---------------- sprite sheet ---------------- */
  function renderSheet() {
    var cv = $('sheetCanvas');
    if (!S.project || !S.frameCvs.length) { cv.width = 0; return; }
    var cols = Math.max(1, Number($('sheetCols').value) || 4);
    S.project.sheetCols = cols;
    var fs = S.project.frameSize;
    var rows = Math.ceil(S.frameCvs.length / cols);
    cv.width = cols * fs.w;
    cv.height = rows * fs.h;
    var ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.imageSmoothingEnabled = false;
    S.frameCvs.forEach(function (_, i) {
      var cell = renderFrameCanvas(i, 1);
      ctx.drawImage(cell, (i % cols) * fs.w, Math.floor(i / cols) * fs.h);
    });
    fitDisplay(cv, 320);
  }
  function sheetExportCanvas(scale) {
    renderSheet();
    var src = $('sheetCanvas');
    var out = I.makeCanvas(src.width * scale, src.height * scale);
    var ctx = out.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(src, 0, 0, out.width, out.height);
    return out;
  }
  function splitSheetImage(cv, how) {
    var rows = Math.max(1, Number($('splitRows').value) || 1);
    var cols = Math.max(1, Number($('splitCols').value) || 1);
    var margin = Math.max(0, Number($('splitMargin').value) || 0);
    var spacing = Math.max(0, Number($('splitSpacing').value) || 0);
    var cw, ch, nx, ny;
    if ($('splitMode').value === 'grid') {
      cw = Math.floor((cv.width - margin * 2 - spacing * (cols - 1)) / cols);
      ch = Math.floor((cv.height - margin * 2 - spacing * (rows - 1)) / rows);
      nx = cols; ny = rows;
    } else {
      cw = Math.max(1, Number($('splitFw').value) || 64);
      ch = Math.max(1, Number($('splitFh').value) || 64);
      nx = Math.max(1, Math.floor((cv.width - margin * 2 + spacing) / (cw + spacing)));
      ny = Math.max(1, Math.floor((cv.height - margin * 2 + spacing) / (ch + spacing)));
    }
    var cells = [];
    for (var r = 0; r < ny; r++) {
      for (var c = 0; c < nx; c++) {
        var x = margin + c * (cw + spacing);
        var y = margin + r * (ch + spacing);
        if (x + cw > cv.width || y + ch > cv.height) continue;
        cells.push(I.cropCanvas(cv, { x: x, y: y, w: cw, h: ch }));
      }
    }
    var align = $('splitAlign').value;
    var ms = Math.round(1000 / (Number($('animFps').value) || 8));
    var targetW = cw, targetH = ch;
    if (align === 'bottom') {
      var maxW = 1, maxH = 1;
      cells = cells.map(function (cell) {
        var b = I.contentBounds(cell, 8);
        if (!b) return null;
        var trimmed = I.cropCanvas(cell, b);
        if (trimmed.width > maxW) maxW = trimmed.width;
        if (trimmed.height > maxH) maxH = trimmed.height;
        return trimmed;
      }).filter(Boolean);
      if (how === 'replace' || !S.frameCvs.length) { targetW = maxW; targetH = maxH; }
      else { targetW = S.project.frameSize.w; targetH = S.project.frameSize.h; }
      cells = cells.map(function (t) {
        var out = I.makeCanvas(targetW, targetH);
        var ctx = out.getContext('2d');
        ctx.imageSmoothingEnabled = false;
        var s = Math.min(1, targetW / t.width, targetH / t.height);
        ctx.drawImage(t, Math.round((targetW - t.width * s) / 2), Math.round(targetH - t.height * s), t.width * s, t.height * s);
        return out;
      });
    }
    if (how === 'replace') {
      S.frameCvs = cells;
      S.project.frameSize = { w: targetW, h: targetH };
      S.project.frames = cells.map(function () { return { img: '', ms: ms, dx: 0, dy: 0 }; });
      S.currentFrame = 0;
    } else {
      cells.forEach(function (cell) {
        S.frameCvs.push(cell);
        S.project.frames.push({ img: '', ms: ms, dx: 0, dy: 0 });
      });
    }
    syncFrames();
    save();
    toast(cells.length + 'フレームを取り込みました');
  }

  /* ---------------- pixel editor ---------------- */
  var editWork = null;
  var editTool = 'pen';
  function editZoom() {
    if (!editWork) return 4;
    return Math.max(1, Math.min(20, Math.floor(300 / Math.max(editWork.width, editWork.height)) || 1));
  }
  function syncEditFrameSel() {
    var sel = $('editFrameSel');
    sel.innerHTML = '';
    S.frameCvs.forEach(function (_, i) {
      var o = document.createElement('option');
      o.value = i;
      o.textContent = 'フレーム ' + (i + 1);
      sel.appendChild(o);
    });
    if (S.editIndex >= S.frameCvs.length) S.editIndex = 0;
    sel.value = S.editIndex;
  }
  function loadEditFrame(i) {
    if (!S.frameCvs.length) { editWork = null; $('editCanvas').width = 0; return; }
    S.editIndex = Math.max(0, Math.min(S.frameCvs.length - 1, i));
    editWork = I.cloneCanvas(S.frameCvs[S.editIndex]);
    S.undoStack = [];
    S.redoStack = [];
    drawEditor();
  }
  function drawEditor() {
    if (!editWork) return;
    var z = editZoom();
    var cv = $('editCanvas');
    cv.width = editWork.width * z;
    cv.height = editWork.height * z;
    var ctx = cv.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.drawImage(editWork, 0, 0, cv.width, cv.height);
    if ($('gridChk').checked && z >= 5) {
      ctx.strokeStyle = 'rgba(128,128,160,0.35)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (var x = 0; x <= editWork.width; x++) { ctx.moveTo(x * z + 0.5, 0); ctx.lineTo(x * z + 0.5, cv.height); }
      for (var y = 0; y <= editWork.height; y++) { ctx.moveTo(0, y * z + 0.5); ctx.lineTo(cv.width, y * z + 0.5); }
      ctx.stroke();
    }
  }
  function commitEdit() {
    if (!editWork) return;
    S.frameCvs[S.editIndex] = I.cloneCanvas(editWork);
    syncFrames();
    save();
  }
  function pushUndo() {
    if (!editWork) return;
    S.undoStack.push(I.canvasToDataURL(editWork));
    if (S.undoStack.length > 40) S.undoStack.shift();
    S.redoStack = [];
  }
  function restoreEdit(url, stackFrom, stackTo) {
    if (!url) return;
    stackTo.push(I.canvasToDataURL(editWork));
    I.dataURLToCanvas(url).then(function (cv) {
      editWork = cv;
      drawEditor();
      commitEdit();
    });
  }
  function editPixelPos(e) {
    var cv = $('editCanvas');
    var r = cv.getBoundingClientRect();
    var z = editZoom();
    var x = Math.floor((e.clientX - r.left) * cv.width / r.width / z);
    var y = Math.floor((e.clientY - r.top) * cv.height / r.height / z);
    if (x < 0 || y < 0 || x >= editWork.width || y >= editWork.height) return null;
    return { x: x, y: y };
  }
  function applyTool(p, isDown) {
    if (!editWork || !p) return;
    var ctx = editWork.getContext('2d');
    var img = ctx.getImageData(0, 0, editWork.width, editWork.height);
    var d = img.data;
    var o = (p.y * editWork.width + p.x) * 4;
    var rgb = hexToRgb($('editColor').value);
    if (editTool === 'picker') {
      if (!isDown || d[o + 3] === 0) return;
      $('editColor').value = C.toHex([d[o], d[o + 1], d[o + 2]]);
      setEditTool('pen');
      return;
    }
    if (editTool === 'pen') {
      d[o] = rgb[0]; d[o + 1] = rgb[1]; d[o + 2] = rgb[2]; d[o + 3] = 255;
    } else if (editTool === 'eraser') {
      d[o + 3] = 0;
    } else if (editTool === 'fill' && isDown) {
      floodFill(img, p.x, p.y, [d[o], d[o + 1], d[o + 2], d[o + 3]], [rgb[0], rgb[1], rgb[2], 255]);
    } else if (editTool === 'replace' && isDown) {
      var tr = d[o], tg = d[o + 1], tb = d[o + 2], ta = d[o + 3];
      for (var i = 0; i < d.length; i += 4) {
        if (d[i] === tr && d[i + 1] === tg && d[i + 2] === tb && d[i + 3] === ta) {
          d[i] = rgb[0]; d[i + 1] = rgb[1]; d[i + 2] = rgb[2]; d[i + 3] = 255;
        }
      }
    } else {
      return;
    }
    ctx.putImageData(img, 0, 0);
    drawEditor();
  }
  function floodFill(img, sx, sy, from, to) {
    if (from[0] === to[0] && from[1] === to[1] && from[2] === to[2] && from[3] === to[3]) return;
    var w = img.width, h = img.height, d = img.data;
    var stack = [[sx, sy]];
    while (stack.length) {
      var cur = stack.pop();
      var x = cur[0], y = cur[1];
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      var o = (y * w + x) * 4;
      if (d[o] !== from[0] || d[o + 1] !== from[1] || d[o + 2] !== from[2] || d[o + 3] !== from[3]) continue;
      d[o] = to[0]; d[o + 1] = to[1]; d[o + 2] = to[2]; d[o + 3] = to[3];
      stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
    }
  }
  function setEditTool(tool) {
    editTool = tool;
    ['Pen', 'Eraser', 'Picker', 'Fill', 'Replace'].forEach(function (t) {
      $('tool' + t + 'Btn').classList.toggle('active', tool === t.toLowerCase());
    });
  }
  function bindEditor() {
    var cv = $('editCanvas');
    var drawing = false;
    cv.addEventListener('pointerdown', function (e) {
      if (!editWork) return;
      var p = editPixelPos(e);
      if (!p) return;
      pushUndo();
      drawing = true;
      cv.setPointerCapture(e.pointerId);
      applyTool(p, true);
    });
    cv.addEventListener('pointermove', function (e) {
      if (!drawing) return;
      var p = editPixelPos(e);
      if (p) applyTool(p, false);
    });
    cv.addEventListener('pointerup', function () {
      if (drawing) { drawing = false; commitEdit(); }
    });
  }

  /* ---------------- exports ---------------- */
  function exportBaseName() {
    var raw = ($('exportName').value || '').trim().replace(/[\\/:*?"<>|]/g, '').replace(/\.(gif|png|zip)$/i, '');
    return raw || (S.project ? S.project.name.replace(/[\\/:*?"<>|]/g, '') : '') || 'pixel-animation';
  }
  function sequenceFrames() {
    var idx = S.frameCvs.map(function (_, i) { return i; });
    if (S.project.animMode === 'pingpong' && idx.length > 2) {
      idx = idx.concat(idx.slice(1, -1).reverse());
    }
    return idx;
  }
  function renderedSeq(scale) {
    return sequenceFrames().map(function (i) {
      return { canvas: renderFrameCanvas(i, scale), ms: frameMeta(i).ms || 120 };
    });
  }
  function doExportGif() {
    if (!requireProject() || !S.frameCvs.length) { toast('フレームがありません'); return; }
    var scale = Number($('exportScale').value) || 1;
    var loop = S.project.animMode === 'once' ? null : 0;
    var blob = X.encodeGIF(renderedSeq(scale), loop);
    I.download(blob, exportBaseName() + '.gif');
    toast('GIFを書き出しました');
  }
  function doExportApng() {
    if (!requireProject() || !S.frameCvs.length) { toast('フレームがありません'); return; }
    var scale = Number($('exportScale').value) || 1;
    var frames = renderedSeq(scale);
    var fs = S.project.frameSize;
    Promise.all(frames.map(function (f) {
      return I.canvasToBlob(f.canvas).then(function (b) { return b.arrayBuffer(); })
        .then(function (ab) { return { png: new Uint8Array(ab), ms: f.ms }; });
    })).then(function (list) {
      var loop = S.project.animMode === 'once' ? 1 : 0;
      var blob = X.encodeAPNG(list, loop, fs.w * scale, fs.h * scale);
      I.download(blob, exportBaseName() + '.png');
      toast('APNGを書き出しました');
    });
  }
  function doExportFramesZip() {
    if (!requireProject() || !S.frameCvs.length) { toast('フレームがありません'); return; }
    var scale = Number($('exportScale').value) || 1;
    var frames = S.frameCvs.map(function (_, i) { return renderFrameCanvas(i, scale); });
    Promise.all(frames.map(function (cv) { return I.canvasToBlob(cv); })).then(function (blobs) {
      return Promise.all(blobs.map(function (b) { return b.arrayBuffer(); }));
    }).then(function (abs) {
      var files = abs.map(function (ab, i) {
        return { name: String(i + 1).padStart(2, '0') + '.png', data: new Uint8Array(ab) };
      });
      I.download(Z.createZip(files), exportBaseName() + '-frames.zip');
      toast('フレーム別PNGをZIPで書き出しました');
    });
  }

  /* ---------------- wiring ---------------- */
  function setTheme(dark) {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    localStorage.setItem('ps-theme', dark ? 'dark' : 'light');
    $('themeBtn').textContent = dark ? '☀️' : '🌙';
  }
  function bindAll() {
    document.querySelectorAll('.tabbar .tab').forEach(function (t) {
      t.addEventListener('click', function () {
        var v = t.dataset.view;
        if (v !== 'viewHome' && v !== 'viewSettings' && !S.project) {
          toast('まずプロジェクトを作成してください');
          return;
        }
        showView(v);
      });
    });
    var themeToggle = function () {
      setTheme(document.documentElement.dataset.theme !== 'dark');
    };
    $('themeBtn').addEventListener('click', themeToggle);
    $('themeBtn2').addEventListener('click', themeToggle);
    $('helpBtn').addEventListener('click', function () { $('helpModal').hidden = false; });
    $('helpCloseBtn').addEventListener('click', function () { $('helpModal').hidden = true; });

    /* home */
    $('newProjectBtn').addEventListener('click', function () {
      var name = $('newProjectName').value.trim();
      var p = newProjectObj(name || undefined);
      S.project = p;
      S.frameCvs = [];
      S.refCv = null;
      S.resultCv = null;
      $('refCanvas').width = 0;
      $('charCanvas').width = 0;
      $('resultCanvas').width = 0;
      updateProjectLabel();
      applyGenToUI();
      DB.put(p).then(function () {
        $('newProjectName').value = '';
        showView('viewGen');
        toast('プロジェクトを作成しました');
      });
    });
    $('importProjectBtn').addEventListener('click', function () { $('importProjectInput').click(); });
    $('importProjectInput').addEventListener('change', function () {
      var f = $('importProjectInput').files[0];
      $('importProjectInput').value = '';
      if (!f) return;
      f.text().then(function (text) {
        var p = JSON.parse(text);
        if (!p || p.app !== 'pixel-studio' || !p.id) throw new Error('bad file');
        p.id = uid();
        p.updatedAt = Date.now();
        return DB.put(p);
      }).then(function () {
        renderHome();
        toast('バックアップを読み込みました');
      }).catch(function () { toast('読み込めないファイルです'); });
    });

    /* gen: reference */
    $('refDrop').addEventListener('click', function () { $('refInput').click(); });
    $('refInput').addEventListener('change', function () {
      if ($('refInput').files[0]) loadRefFile($('refInput').files[0]);
      $('refInput').value = '';
    });
    ['dragover', 'dragleave', 'drop'].forEach(function (ev) {
      $('refDrop').addEventListener(ev, function (e) {
        e.preventDefault();
        $('refDrop').classList.toggle('drag', ev === 'dragover');
        if (ev === 'drop' && e.dataTransfer.files[0]) loadRefFile(e.dataTransfer.files[0]);
      });
    });
    $('bgRemoveBtn').addEventListener('click', function () {
      if (!S.refCv) { toast('先に参照画像を読み込んでください'); return; }
      var work = I.cloneCanvas(S.refCv);
      I.removeBackground(work, Number($('bgTolerance').value));
      setChar(work);
      toast('背景を透過しました');
    });
    function brushToggle(mode, btn) {
      S.brushMode = S.brushMode === mode ? null : mode;
      $('brushEraseBtn').classList.toggle('active', S.brushMode === 'erase');
      $('brushRestoreBtn').classList.toggle('active', S.brushMode === 'restore');
    }
    $('brushEraseBtn').addEventListener('click', function () { brushToggle('erase'); });
    $('brushRestoreBtn').addEventListener('click', function () { brushToggle('restore'); });
    $('charResetBtn').addEventListener('click', function () {
      if (S.refCv) setChar(I.cloneCanvas(S.refCv));
    });
    $('charTrimBtn').addEventListener('click', function () {
      var cc = charWorking();
      if (cc) setChar(I.trimCanvas(I.cloneCanvas(cc)));
    });
    bindCharBrush();

    /* gen: settings */
    $('genStyle').addEventListener('change', function () {
      var st = $('genStyle').value;
      if (st === 'custom') return;
      var p = C.PRESETS[st];
      $('genRes').value = String(p.res);
      $('genResCustomWrap').hidden = true;
      $('genColors').value = p.colors;
      $('genColorsVal').textContent = p.colors;
      $('genDither').value = p.dither;
      $('genOutline').value = String(p.outline);
      $('genSat').value = p.sat || 0;
      $('genSatVal').textContent = p.sat || 0;
      $('genCon').value = p.con || 0;
      $('genConVal').textContent = p.con || 0;
    });
    $('genRes').addEventListener('change', function () {
      $('genResCustomWrap').hidden = $('genRes').value !== 'custom';
    });
    [['genColors', 'genColorsVal'], ['genBright', 'genBrightVal'], ['genSat', 'genSatVal'], ['genCon', 'genConVal']]
      .forEach(function (pair) {
        $(pair[0]).addEventListener('input', function () { $(pair[1]).textContent = $(pair[0]).value; });
      });
    $('genBgMode').addEventListener('change', function () {
      $('genBgColorWrap').hidden = $('genBgMode').value !== 'color';
    });
    $('convertBtn').addEventListener('click', doConvert);
    $('genResetBtn').addEventListener('click', function () {
      $('genStyle').value = 'normal';
      $('genRes').value = '64';
      $('genResCustomWrap').hidden = true;
      $('genResCustom').value = 64;
      $('genColors').value = 64;
      $('genColorsVal').textContent = '64';
      $('genDither').value = 'fs';
      $('genOutline').value = '1';
      $('genHead').value = 'original';
      $('genDetail').checked = true;
      $('genBgMode').value = 'transparent';
      $('genBgColor').value = '#ffffff';
      $('genBgColorWrap').hidden = true;
      $('genBright').value = 0;
      $('genBrightVal').textContent = '0';
      $('genSat').value = 0;
      $('genSatVal').textContent = '0';
      $('genCon').value = 0;
      $('genConVal').textContent = '0';
      toast('設定を初期値に戻しました');
    });
    $('resultToFrameBtn').addEventListener('click', function () {
      if (!S.resultCv) { toast('先にドット絵を生成してください'); return; }
      var ms = Math.round(1000 / (Number($('animFps').value) || 8));
      if (!S.frameCvs.length) {
        S.project.frameSize = { w: S.resultCv.width, h: S.resultCv.height };
        S.frameCvs.push(I.cloneCanvas(S.resultCv));
      } else {
        var fs = S.project.frameSize;
        var placed = I.makeCanvas(fs.w, fs.h);
        var ctx = placed.getContext('2d');
        ctx.imageSmoothingEnabled = false;
        var s = Math.min(fs.w / S.resultCv.width, fs.h / S.resultCv.height, 1);
        ctx.drawImage(S.resultCv, Math.round((fs.w - S.resultCv.width * s) / 2), Math.round(fs.h - S.resultCv.height * s), S.resultCv.width * s, S.resultCv.height * s);
        S.frameCvs.push(placed);
      }
      S.project.frames.push({ img: '', ms: ms, dx: 0, dy: 0 });
      syncFrames();
      save();
      toast('フレームに追加しました');
    });
    $('resultReplaceFramesBtn').addEventListener('click', function () {
      if (!S.resultCv) { toast('先にドット絵を生成してください'); return; }
      S.project.frameSize = { w: S.resultCv.width, h: S.resultCv.height };
      S.frameCvs = [I.cloneCanvas(S.resultCv)];
      S.project.frames = [{ img: '', ms: 120, dx: 0, dy: 0 }];
      S.currentFrame = 0;
      syncFrames();
      save();
      showView('viewAnim');
      toast('アニメ画面で動作プリセットを選んでください');
    });
    $('resultSavePngBtn').addEventListener('click', function () {
      if (!S.resultCv) { toast('先にドット絵を生成してください'); return; }
      var out = I.makeCanvas(S.resultCv.width * 4, S.resultCv.height * 4);
      var ctx = out.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(S.resultCv, 0, 0, out.width, out.height);
      I.canvasToBlob(out).then(function (b) {
        I.shareOrDownload(b, 'pixel.png', 'image/png');
      });
    });

    /* anim */
    $('playBtn').addEventListener('click', function () { setPlaying(!S.playing); });
    $('stepBackBtn').addEventListener('click', function () {
      if (!S.frameCvs.length) return;
      S.currentFrame = (S.currentFrame - 1 + S.frameCvs.length) % S.frameCvs.length;
      renderFrameStrip(); drawAnimFrame();
    });
    $('stepFwdBtn').addEventListener('click', function () {
      if (!S.frameCvs.length) return;
      S.currentFrame = (S.currentFrame + 1) % S.frameCvs.length;
      renderFrameStrip(); drawAnimFrame();
    });
    $('animMode').addEventListener('change', function () {
      if (S.project) { S.project.animMode = $('animMode').value; save(); }
    });
    $('animFps').addEventListener('input', function () {
      $('animFpsVal').textContent = $('animFps').value;
      var ms = Math.round(1000 / Number($('animFps').value));
      S.frameCvs.forEach(function (_, i) { setFrameMeta(i, { ms: ms }); });
      renderFrameStrip();
      save();
    });
    $('onionChk').addEventListener('change', drawAnimFrame);
    $('presetSel').addEventListener('change', function () {
      $('presetNameWrap').hidden = $('presetSel').value !== 'custom';
    });
    $('presetGenBtn').addEventListener('click', generatePreset);
    $('importFramesBtn').addEventListener('click', function () { $('importFramesInput').click(); });
    $('importFramesInput').addEventListener('change', function () {
      importFrameFiles($('importFramesInput').files);
      $('importFramesInput').value = '';
    });
    $('frameMs').addEventListener('change', function () {
      setFrameMeta(S.currentFrame, { ms: Math.max(20, Number($('frameMs').value) || 120) });
      renderFrameStrip(); save();
    });
    $('frameDx').addEventListener('change', function () {
      setFrameMeta(S.currentFrame, { dx: Number($('frameDx').value) || 0 });
      drawAnimFrame(); save();
    });
    $('frameDy').addEventListener('change', function () {
      setFrameMeta(S.currentFrame, { dy: Number($('frameDy').value) || 0 });
      drawAnimFrame(); save();
    });
    $('frameDupBtn').addEventListener('click', function () {
      if (!S.frameCvs.length) return;
      var i = S.currentFrame;
      S.frameCvs.splice(i + 1, 0, I.cloneCanvas(S.frameCvs[i]));
      var m = frameMeta(i);
      S.project.frames.splice(i + 1, 0, { img: '', ms: m.ms, dx: m.dx, dy: m.dy });
      S.currentFrame = i + 1;
      syncFrames(); save(); renderFrameStrip(); drawAnimFrame();
    });
    $('frameDelBtn').addEventListener('click', function () {
      if (!S.frameCvs.length) return;
      if (!confirm('このフレームを削除しますか？')) return;
      S.frameCvs.splice(S.currentFrame, 1);
      S.project.frames.splice(S.currentFrame, 1);
      S.currentFrame = Math.max(0, S.currentFrame - 1);
      syncFrames(); save(); renderFrameStrip(); drawAnimFrame();
    });
    $('frameAddBtn').addEventListener('click', function () {
      if (!S.project) return;
      var fs = S.project.frameSize;
      S.frameCvs.splice(S.currentFrame + 1, 0, I.makeCanvas(fs.w, fs.h));
      S.project.frames.splice(S.currentFrame + 1, 0, { img: '', ms: 120, dx: 0, dy: 0 });
      S.currentFrame += 1;
      syncFrames(); save(); renderFrameStrip(); drawAnimFrame();
    });
    function moveFrame(dir) {
      var i = S.currentFrame, j = i + dir;
      if (j < 0 || j >= S.frameCvs.length) return;
      var tc = S.frameCvs[i]; S.frameCvs[i] = S.frameCvs[j]; S.frameCvs[j] = tc;
      var tm = S.project.frames[i]; S.project.frames[i] = S.project.frames[j]; S.project.frames[j] = tm;
      S.currentFrame = j;
      syncFrames(); save(); renderFrameStrip(); drawAnimFrame();
    }
    $('frameLeftBtn').addEventListener('click', function () { moveFrame(-1); });
    $('frameRightBtn').addEventListener('click', function () { moveFrame(1); });
    $('exportGifBtn').addEventListener('click', doExportGif);
    $('exportApngBtn').addEventListener('click', doExportApng);
    $('exportFramesZipBtn').addEventListener('click', doExportFramesZip);
    $('exportFramePngBtn').addEventListener('click', function () {
      if (!S.frameCvs.length) { toast('フレームがありません'); return; }
      var scale = Number($('exportScale').value) || 1;
      I.canvasToBlob(renderFrameCanvas(S.currentFrame, scale)).then(function (b) {
        I.shareOrDownload(b, exportBaseName() + '-' + String(S.currentFrame + 1).padStart(2, '0') + '.png', 'image/png');
      });
    });

    /* sheet */
    $('sheetCols').addEventListener('change', function () { renderSheet(); save(); });
    $('sheetSaveBtn').addEventListener('click', function () {
      if (!S.frameCvs.length) { toast('フレームがありません'); return; }
      I.canvasToBlob(sheetExportCanvas(Number($('sheetScale').value) || 1)).then(function (b) {
        I.download(b, exportBaseName() + '-sheet.png');
      });
    });
    $('sheetShareBtn').addEventListener('click', function () {
      if (!S.frameCvs.length) { toast('フレームがありません'); return; }
      I.canvasToBlob(sheetExportCanvas(Number($('sheetScale').value) || 1)).then(function (b) {
        I.shareOrDownload(b, exportBaseName() + '-sheet.png', 'image/png');
      });
    });
    $('splitImportBtn').addEventListener('click', function () { $('splitInput').click(); });
    $('splitInput').addEventListener('change', function () {
      var f = $('splitInput').files[0];
      $('splitInput').value = '';
      if (!f || !requireProject()) return;
      I.loadImage(f).then(function (cv) {
        splitSheetImage(cv, $('splitHow').value);
        showView('viewAnim');
      }).catch(function () { toast('シートを読み込めませんでした'); });
    });

    /* editor */
    $('editFrameSel').addEventListener('change', function () {
      loadEditFrame(Number($('editFrameSel').value));
    });
    $('toolPenBtn').addEventListener('click', function () { setEditTool('pen'); });
    $('toolEraserBtn').addEventListener('click', function () { setEditTool('eraser'); });
    $('toolPickerBtn').addEventListener('click', function () { setEditTool('picker'); });
    $('toolFillBtn').addEventListener('click', function () { setEditTool('fill'); });
    $('toolReplaceBtn').addEventListener('click', function () { setEditTool('replace'); });
    $('gridChk').addEventListener('change', drawEditor);
    $('undoBtn').addEventListener('click', function () {
      if (S.undoStack.length) restoreEdit(S.undoStack.pop(), S.undoStack, S.redoStack);
    });
    $('redoBtn').addEventListener('click', function () {
      if (S.redoStack.length) restoreEdit(S.redoStack.pop(), S.redoStack, S.undoStack);
    });
    $('flipBtn').addEventListener('click', function () {
      if (!editWork) return;
      pushUndo();
      var out = I.makeCanvas(editWork.width, editWork.height);
      var ctx = out.getContext('2d');
      ctx.translate(editWork.width, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(editWork, 0, 0);
      editWork = out;
      drawEditor();
      commitEdit();
    });
    $('paletteAddBtn').addEventListener('click', function () {
      if (!S.project) return;
      var hex = $('editColor').value.toLowerCase();
      if (S.project.palette.indexOf(hex) < 0) {
        S.project.palette.push(hex);
        renderEditPalette();
        save();
      }
    });
    $('paletteFromFrameBtn').addEventListener('click', function () {
      if (!editWork || !S.project) return;
      S.project.palette = C.paletteFromCanvas(editWork, 64);
      renderEditPalette();
      save();
      toast('フレームの色をパレットにしました');
    });
    bindEditor();

    /* settings */
    $('wipeBtn').addEventListener('click', function () {
      if (!confirm('全プロジェクトを削除しますか？この操作は取り消せません')) return;
      DB.clear().then(function () {
        S.project = null;
        S.frameCvs = [];
        updateProjectLabel();
        showView('viewHome');
        toast('全プロジェクトを削除しました');
      });
    });
  }
  function renderEditPalette() {
    if (!S.project) return;
    renderPaletteRow($('editPalette'), S.project.palette, function (hex) {
      $('editColor').value = hex;
    });
  }
  var __loadEditFrame = loadEditFrame;
  loadEditFrame = function (i) {
    __loadEditFrame(i);
    renderEditPalette();
  };

  /* ---------------- init ---------------- */
  setTheme(localStorage.getItem('ps-theme') === 'dark');
  bindAll();
  renderHome();
})();
