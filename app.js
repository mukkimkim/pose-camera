'use strict';
const $ = (id) => document.getElementById(id);
const video = $('video'), overlay = $('overlay');
const TIMERS = [0, 3, 10];
const RATIOS = [['3:4', 3 / 4], ['9:16', 9 / 16], ['1:1', 1]];
const stage = $('stage');

let stream = null;
let facing = 'environment';
let timerIndex = 0;
let countdown = null;
let overlayUrl = null;
let shotFile = null;
let selectedKey = null;
let ratioIndex = 0;
let target = 'overlay'; // ピンチの対象：'overlay'（お手本）か 'camera'
let zoom = 1;
let pose = { x: 0, y: 0, scale: 1, mirrored: false }; // x, y は画面の幅・高さに対する割合
let gridUrls = [];
let cameraRequest = 0;

// ---- カメラ ----
function stopCamera() {
  cameraRequest++;
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  $('shutter').disabled = true;
}

async function startCamera() {
  stopCamera();
  const request = cameraRequest;
  $('error').hidden = true;
  try {
    const s = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: facing, width: { ideal: 2560 }, height: { ideal: 1920 } }
    });
    if (request !== cameraRequest) { s.getTracks().forEach((t) => t.stop()); return; }
    stream = s;
    video.srcObject = s;
    applyVideo();
    await video.play();
    $('shutter').disabled = false;
  } catch (e) {
    if (request !== cameraRequest) return;
    $('errorText').textContent = 'カメラを使えません。カメラの使用を「許可」してください。';
    $('error').hidden = false;
  }
}

// ---- 撮影 ----
function cancelCountdown() {
  clearInterval(countdown);
  countdown = null;
  $('count').hidden = true;
}

function pressShutter() {
  if (countdown) { cancelCountdown(); return; }
  let left = TIMERS[timerIndex];
  if (!left) { capture(); return; }
  $('count').textContent = left;
  $('count').hidden = false;
  countdown = setInterval(() => {
    left--;
    if (left > 0) { $('count').textContent = left; return; }
    cancelCountdown();
    capture();
  }, 1000);
}

// 画面に見えている範囲（画角とズームを反映）を切り出す。お手本とグリッドは写らない
function capture() {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw) return;
  const r = RATIOS[ratioIndex][1];
  const w = Math.round(Math.min(vw, vh * r) / zoom);
  const h = Math.round(Math.min(vh, vw / r) / zoom);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d').drawImage(video, (vw - w) / 2, (vh - h) / 2, w, h, 0, 0, w, h);
  canvas.toBlob((blob) => {
    if (!blob) return;
    shotFile = new File([blob], `pose-${Date.now()}.jpg`, { type: 'image/jpeg' });
    URL.revokeObjectURL($('shot').src);
    $('shot').src = URL.createObjectURL(shotFile);
    stopCamera();
    show('review');
  }, 'image/jpeg', 0.95);
}

async function save() {
  if (navigator.canShare && navigator.canShare({ files: [shotFile] })) {
    try { await navigator.share({ files: [shotFile] }); } catch (e) { /* 閉じただけなら何もしない */ }
    return;
  }
  const a = document.createElement('a');
  a.href = $('shot').src;
  a.download = shotFile.name;
  a.click();
}

// ---- お手本の保存（iPhoneの中だけ） ----
let dbPromise = null;
function openDb() {
  dbPromise = dbPromise || new Promise((resolve, reject) => {
    const req = indexedDB.open('pose-camera', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('poses', { autoIncrement: true });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function store(mode, work) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('poses', mode);
    const result = work(tx.objectStore('poses'));
    tx.oncomplete = () => resolve(result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

// 容量を節約するため、長い辺を1600pxまで縮める
function shrink(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      c.toBlob((b) => (b ? resolve(b) : reject(new Error('変換失敗'))), 'image/jpeg', 0.85);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('読み込み失敗')); };
    img.src = url;
  });
}

async function addFiles(files) {
  let failed = 0;
  for (const file of files) {
    try {
      const blob = await shrink(file);
      await store('readwrite', (s) => s.add(blob));
    } catch (e) { failed++; }
  }
  await renderGrid();
  if (failed) alert(`${failed}枚を追加できませんでした。`);
}

async function renderGrid() {
  const items = [];
  await store('readonly', (s) => {
    s.openCursor().onsuccess = (e) => {
      const cursor = e.target.result;
      if (cursor) { items.push([cursor.key, cursor.value]); cursor.continue(); }
    };
  });
  gridUrls.forEach((u) => URL.revokeObjectURL(u));
  gridUrls = [];
  $('grid').textContent = '';
  for (const [key, blob] of items.reverse()) {
    const button = document.createElement('button');
    const img = document.createElement('img');
    img.src = URL.createObjectURL(blob);
    img.alt = 'お手本';
    gridUrls.push(img.src);
    button.append(img);
    button.classList.toggle('selected', key === selectedKey);
    button.onclick = () => {
      if (key !== selectedKey) setOverlay(blob, key);
      closeList();
    };
    $('grid').append(button);
  }
  $('empty').hidden = items.length > 0;
  $('delete').hidden = selectedKey === null;
}

async function deleteSelected() {
  if (selectedKey === null || !confirm('選択中のお手本を削除しますか？')) return;
  const key = selectedKey;
  await store('readwrite', (s) => s.delete(key));
  setOverlay(null);
  await renderGrid();
}

function setOverlay(blob, key = null) {
  if (overlayUrl) URL.revokeObjectURL(overlayUrl);
  overlayUrl = blob ? URL.createObjectURL(blob) : null;
  selectedKey = blob ? key : null;
  pose = { x: 0, y: 0, scale: 1, mirrored: false };
  applyOverlay();
  if (overlayUrl) overlay.src = overlayUrl; else overlay.removeAttribute('src');
  overlay.hidden = !overlayUrl;
  $('mirror').disabled = !overlayUrl;
}

// ---- 移動・拡大縮小 ----
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

function applyOverlay() {
  const sx = pose.mirrored ? -pose.scale : pose.scale;
  overlay.style.transform =
    `translate(${pose.x * stage.clientWidth}px, ${pose.y * stage.clientHeight}px) scale(${sx}, ${pose.scale})`;
}

function applyVideo() {
  video.style.transform = `scale(${facing === 'user' ? -zoom : zoom}, ${zoom})`;
  updateTarget();
}

function updateTarget() {
  $('target').textContent = target === 'overlay' ? '指で動かす：お手本' : `指で拡大：カメラ ${zoom.toFixed(1)}倍`;
}

const fingers = new Map();

// 指の中心位置と、2本指の間隔
function touchState() {
  const box = stage.getBoundingClientRect();
  const p = [...fingers.values()].slice(0, 2);
  return {
    x: p.reduce((sum, f) => sum + f.x, 0) / p.length - box.left - box.width / 2,
    y: p.reduce((sum, f) => sum + f.y, 0) / p.length - box.top - box.height / 2,
    d: p.length === 2 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0
  };
}

stage.addEventListener('pointerdown', (e) => {
  if (e.target.closest('button')) return;
  stage.setPointerCapture(e.pointerId);
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
});

stage.addEventListener('pointermove', (e) => {
  if (!fingers.has(e.pointerId)) return;
  const before = touchState();
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  const after = touchState();
  const ratio = before.d && after.d ? after.d / before.d : 1;
  if (target === 'camera') {
    zoom = clamp(zoom * ratio, 1, 4);
    applyVideo();
  } else if (overlayUrl) {
    const w = stage.clientWidth, h = stage.clientHeight;
    const scale = clamp(pose.scale * ratio, 0.3, 5);
    const k = scale / pose.scale;
    // 指の間にある点を中心に拡大する
    pose.x = clamp((after.x - (before.x - pose.x * w) * k) / w, -1, 1);
    pose.y = clamp((after.y - (before.y - pose.y * h) * k) / h, -1, 1);
    pose.scale = scale;
    applyOverlay();
  }
});

for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  stage.addEventListener(type, (e) => fingers.delete(e.pointerId));
}
// Safariがページ全体を拡大するのを止める
document.addEventListener('gesturestart', (e) => e.preventDefault());
new ResizeObserver(applyOverlay).observe(stage);

// ---- 画面の切り替え ----
function show(name) {
  for (const id of ['camera', 'list', 'review']) $(id).hidden = id !== name;
}

function openList() {
  cancelCountdown();
  stopCamera();
  fingers.clear();
  show('list');
  renderGrid().catch(() => alert('お手本を読み込めませんでした。'));
}

function closeList() { show('camera'); startCamera(); }

$('shutter').onclick = pressShutter;
$('timer').onclick = () => {
  cancelCountdown();
  timerIndex = (timerIndex + 1) % TIMERS.length;
  $('timer').textContent = TIMERS[timerIndex] ? `タイマー ${TIMERS[timerIndex]}秒` : 'タイマー なし';
};
$('flip').onclick = () => {
  cancelCountdown();
  facing = facing === 'user' ? 'environment' : 'user';
  startCamera();
};
$('mirror').onclick = () => { pose.mirrored = !pose.mirrored; applyOverlay(); };
$('gridToggle').onclick = () => {
  const on = $('lines').hidden;
  $('lines').hidden = !on;
  $('gridToggle').textContent = on ? 'グリッド オン' : 'グリッド オフ';
  $('gridToggle').setAttribute('aria-pressed', on);
};
$('ratio').onclick = () => {
  ratioIndex = (ratioIndex + 1) % RATIOS.length;
  $('ratio').textContent = RATIOS[ratioIndex][0];
  stage.style.setProperty('--r', RATIOS[ratioIndex][1]);
};
$('target').onclick = () => {
  target = target === 'overlay' ? 'camera' : 'overlay';
  updateTarget();
};
// いま指で動かしている方だけを元に戻す
$('reset').onclick = () => {
  if (target === 'camera') { zoom = 1; applyVideo(); return; }
  pose = { ...pose, x: 0, y: 0, scale: 1 };
  applyOverlay();
};
$('opacity').oninput = (e) => { overlay.style.opacity = e.target.value / 100; };
overlay.style.opacity = $('opacity').value / 100;
$('retry').onclick = startCamera;
$('openList').onclick = openList;
$('closeList').onclick = closeList;
$('none').onclick = () => { setOverlay(null); closeList(); };
$('delete').onclick = () => deleteSelected().catch(() => alert('削除できませんでした。'));
$('file').onchange = async (e) => {
  await addFiles([...e.target.files]);
  e.target.value = '';
};
$('back').onclick = () => { show('camera'); startCamera(); };
$('save').onclick = save;

// アプリを離れたらカメラを止め、戻ったら再開する
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { cancelCountdown(); stopCamera(); }
  else if (!$('camera').hidden) startCamera();
});

startCamera();
