'use strict';

/* ============ helpers ============ */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const uid = () => 'c' + Math.random().toString(36).slice(2, 9);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

function fmt(t) {
  t = Math.max(0, t || 0);
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return m + ':' + String(s).padStart(2, '0');
}
function fmtP(t) {
  t = Math.max(0, t || 0);
  const m = Math.floor(t / 60);
  const s = t % 60;
  return m + ':' + s.toFixed(1).padStart(4, '0');
}
function once(el, ev, timeout = 8000) {
  return new Promise((res) => {
    let done = false;
    const h = () => { if (done) return; done = true; clearTimeout(t); el.removeEventListener(ev, h); res(true); };
    const t = setTimeout(h, timeout);
    el.addEventListener(ev, h);
  });
}

/* ============ state ============ */
const S = {
  projectId: null,
  projName: 'مشروع جديد',
  clips: [],
  selectedId: null,
  playhead: 0,
  playing: false,
  activeIndex: -1,
  res: { w: 720, h: 1280 },
  exporting: false,
  cancelExport: false,
  undo: [],
  scrubbing: false,
  exportOpts: { long: 720, fps: 30, bitrate: 4000000 },
  textSel: null,
  overlays: [],
  selOverlay: null,
  multi: [],
};

const els = {
  video: $('#video'),
  preview: $('#preview'),
  empty: $('#empty'),
  tl: $('#tl'),
  tlInner: $('#tlInner'),
  tlRuler: $('#tlRuler'),
  laneVideo: $('#laneVideo'),
  laneOver: $('#laneOver'),
  laneAudio: $('#laneAudio'),
  laneText: $('#laneText'),
  playhead: $('#playhead'),
  playBtn: $('#playBtn'),
  timeLabel: $('#timeLabel'),
  exportBtn: $('#exportBtn'),
  undoBtn: $('#undoBtn'),
  fileInput: $('#fileInput'),
  toast: $('#toast'),
};
const pctx = els.preview.getContext('2d', { alpha: false });

/* ============ audio graph ============ */
let audioCtx = null, srcNode = null, clipGain = null, monitorGain = null, streamDest = null;

function ensureAudio() {
  if (audioCtx) return;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  try {
    audioCtx = new AC();
    srcNode = audioCtx.createMediaElementSource(els.video);
    clipGain = audioCtx.createGain();
    monitorGain = audioCtx.createGain();
    streamDest = audioCtx.createMediaStreamDestination();
    srcNode.connect(clipGain);
    clipGain.connect(monitorGain);
    clipGain.connect(streamDest);
    monitorGain.connect(audioCtx.destination);
  } catch (e) {
    console.warn('audio graph failed', e);
  }
}
function audioWindow(c) {
  const a = typeof c.audioIn === 'number' ? c.audioIn : c.in;
  const b = typeof c.audioOut === 'number' ? c.audioOut : c.out;
  return [Math.max(c.in, Math.min(a, c.out)), Math.min(c.out, Math.max(b, c.in + 0.1))];
}
function gateAudio(clip, local) {
  if (!clipGain) return;
  const base = clip.muted ? 0 : clip.volume;
  const w = audioWindow(clip);
  const srcT = clip.in + local * clip.speed;
  clipGain.gain.value = (srcT >= w[0] - 0.01 && srcT <= w[1] + 0.01) ? base : 0;
}

function applyGain(clip) {
  if (!clipGain) return;
  const g = clip.muted ? 0 : clip.volume;
  clipGain.gain.value = g;
}

/* ============ clip math ============ */
const clipDur = (c) => Math.max(0.1, (c.out - c.in) / c.speed);
const totalDuration = () => S.clips.reduce((a, c) => a + clipDur(c), 0);
function projectStart(i) {
  let t = 0;
  for (let k = 0; k < i && k < S.clips.length; k++) t += clipDur(S.clips[k]);
  return t;
}
function clipIndexAt(t) {
  if (!S.clips.length) return -1;
  let acc = 0;
  for (let i = 0; i < S.clips.length; i++) {
    const d = clipDur(S.clips[i]);
    if (t < acc + d) return i;
    acc += d;
  }
  return S.clips.length - 1;
}
const selectedClip = () => S.clips.find((c) => c.id === S.selectedId) || null;

/* ============ toast ============ */
let toastT = null;
function toast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => els.toast.classList.remove('show'), 2200);
}

/* ============ import ============ */
function probe(url) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.preload = 'auto';
    v.muted = true;
    v.playsInline = true;
    let settled = false;
    const finish = (out) => { if (settled) return; settled = true; v.removeAttribute('src'); v.load(); resolve(out); };
    const timer = setTimeout(() => finish(null), 12000);
    v.onloadedmetadata = () => {
      const dur = isFinite(v.duration) ? v.duration : 0;
      if (!dur) { clearTimeout(timer); finish(null); return; }
      const grab = () => {
        try {
          const cw = 160;
          const ch = Math.max(1, Math.round((v.videoHeight / v.videoWidth) * cw));
          const c = document.createElement('canvas');
          c.width = cw; c.height = ch;
          c.getContext('2d').drawImage(v, 0, 0, cw, ch);
          const thumb = c.toDataURL('image/jpeg', 0.6);
          clearTimeout(timer);
          finish({ duration: dur, w: v.videoWidth, h: v.videoHeight, thumb });
        } catch (e) {
          clearTimeout(timer);
          finish({ duration: dur, w: v.videoWidth, h: v.videoHeight, thumb: '' });
        }
      };
      v.onseeked = grab;
      try { v.currentTime = Math.min(0.12, dur / 2); } catch (e) { grab(); }
      setTimeout(() => { if (!settled) grab(); }, 2500);
    };
    v.onerror = () => { clearTimeout(timer); finish(null); };
    v.src = url;
  });
}

async function analyzeAudio(file) {
  try {
    ensureAudio();
    if (!audioCtx) return null;
    const buf = await file.arrayBuffer();
    const ab = await audioCtx.decodeAudioData(buf.slice(0));
    const ch = ab.getChannelData(0), n = ch.length;
    const buckets = 480, step = Math.max(1, Math.floor(n / buckets));
    const out = new Array(buckets).fill(0);
    let max = 0;
    for (let b = 0; b < buckets; b++) {
      let pk = 0;
      const s0 = b * step, s1 = Math.min(n, s0 + step);
      const jump = Math.max(1, Math.floor(step / 40));
      for (let j = s0; j < s1; j += jump) { const v = Math.abs(ch[j]); if (v > pk) pk = v; }
      out[b] = pk; if (pk > max) max = pk;
    }
    if (max > 0) for (let b = 0; b < buckets; b++) out[b] = out[b] / max;
    return out;
  } catch (e) { return null; }
}

async function importFiles(files) {
  const list = Array.from(files || []).filter(
    (f) => (f.type && f.type.startsWith('video/')) || /\.(mp4|mov|webm|m4v|mkv|3gp|avi)$/i.test(f.name || '')
  );
  if (!list.length) { toast('اختار ملف فيديو'); return; }
  toast('بجهّز الفيديو…');
  for (const f of list) {
    const url = URL.createObjectURL(f);
    const meta = await probe(url);
    if (!meta) { URL.revokeObjectURL(url); toast('مش قادر أقرا ' + f.name); continue; }
    S.clips.push({
      id: uid(), name: f.name, url, file: f,
      duration: meta.duration, w: meta.w, h: meta.h, thumb: meta.thumb,
      in: 0, out: meta.duration, speed: 1, volume: 1, muted: false, texts: [], peaks: null,
      transform: { scale: 100, x: 0, y: 0, rot: 0 }, kf: { scale: [], x: [], y: [], rot: [] },
      color: { bright: 100, contrast: 100, sat: 100, temp: 0, vig: 0 },
    });
    analyzeAudio(f).then((pk) => { if (pk) { S.clips[S.clips.length - 1].peaks = pk; renderTimeline(); } });
  }
  if (!S.clips.length) return;
  setResolutionFrom(S.clips[0]);
  const last = S.clips[S.clips.length - 1];
  S.selectedId = last.id;
  await seekToProject(projectStart(S.clips.length - 1));
  renderAll();
  toast('اتضاف ' + list.length + ' مقطع');
}

function setResolutionFrom(clip) {
  const ar = (clip.w || 9) / (clip.h || 16);
  let w, h;
  if (ar > 1.05) { w = 1280; h = 720; }
  else if (ar < 0.95) { w = 720; h = 1280; }
  else { w = 960; h = 960; }
  S.res = { w, h };
  els.preview.width = w;
  els.preview.height = h;
}

/* ============ حفظ تلقائي (IndexedDB) ============ */
const DB_NAME = 'v-app-db', DB_VER = 1, STORE = 'project', KEY = 'current';
let saveT = null, dbP = null;
function db() {
  if (dbP) return dbP;
  dbP = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, DB_VER);
    r.onupgradeneeded = () => { const d = r.result; if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }).catch(() => null);
  return dbP;
}
function plainClip(c) {
  return { id: c.id, name: c.name, duration: c.duration, w: c.w, h: c.h, thumb: c.thumb,
    in: c.in, out: c.out, speed: c.speed, volume: c.volume, muted: c.muted,
    texts: JSON.parse(JSON.stringify(c.texts || [])), peaks: c.peaks || null, file: c.file,
    transform: c.transform || { scale: 1, x: 0, y: 0, rot: 0 },
    kf: c.kf || { scale: [], x: [], y: [], rot: [] },
    color: c.color || { bright: 100, contrast: 100, sat: 100, temp: 0, vig: 0 } };
}
async function saveProject() {
  const st0 = document.getElementById('saveState');
  const d = await db();
  if (!d) {
    if (st0) { st0.textContent = 'فشل الحفظ ⚠'; st0.classList.add('show', 'err'); setTimeout(() => st0.classList.remove('show'), 2600); }
    toast('مش قادر أحفظ المشروع على الجهاز');
    return;
  }
  if (!S.projectId) S.projectId = 'p' + Date.now().toString(36);
  const data = { id: S.projectId, name: S.projName, savedAt: Date.now(),
    clips: S.clips.map(plainClip), selectedId: S.selectedId, res: S.res, exportOpts: S.exportOpts,
    overlays: S.overlays.map((o) => ({ ...o })) };
  const ok = await new Promise((res) => {
    try {
      const tx = d.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(data, S.projectId);
      tx.oncomplete = () => res(true);
      tx.onerror = () => res(false);
      tx.onabort = () => res(false);
    } catch (e) { res(false); }
  });
  const st = document.getElementById('saveState');
  if (!ok) {
    if (st) { st.textContent = 'فشل الحفظ ⚠'; st.classList.add('show', 'err'); setTimeout(() => st.classList.remove('show'), 2600); }
    toast('فشل الحفظ — المساحة على الجهاز ممكن تكون اتملأت');
    return;
  }
  try { localStorage.setItem('v-last', S.projectId); } catch (e) {}
  if (st) { st.textContent = 'محفوظ ✓'; st.classList.add('show'); setTimeout(() => st.classList.remove('show'), 1600); }
}
function scheduleSave() { clearTimeout(saveT); saveT = setTimeout(saveProject, 800); }
async function readAll() {
  const d = await db(); if (!d) return [];
  return await new Promise((res) => {
    try {
      const tx = d.transaction(STORE, 'readonly');
      const rq = tx.objectStore(STORE).getAll();
      rq.onsuccess = () => res((rq.result || []).filter((x) => x && x.id && Array.isArray(x.clips)));
      rq.onerror = () => res([]);
    } catch (e) { res([]); }
  });
}
async function readProject(id) {
  const d = await db(); if (!d || !id) return null;
  return await new Promise((res) => {
    try {
      const tx = d.transaction(STORE, 'readonly');
      const rq = tx.objectStore(STORE).get(id);
      rq.onsuccess = () => res(rq.result || null);
      rq.onerror = () => res(null);
    } catch (e) { res(null); }
  });
}
async function hydrateOverlays(rec) {
  const out = [];
  for (const o of rec.overlays || []) {
    if (!o || !o.file) continue;
    const url = URL.createObjectURL(o.file);
    const meta = await probe(url);
    if (!meta) { URL.revokeObjectURL(url); continue; }
    out.push(Object.assign({}, o, {
      url, w: meta.w || o.w, h: meta.h || o.h,
      duration: meta.duration || o.duration, thumb: meta.thumb || o.thumb,
    }));
  }
  return out;
}

async function hydrate(rec) {
  const out = [];
  const urlCache = new Map();
  for (const c of rec.clips || []) {
    if (!c || !c.file) continue;
    const key = clipSrcKey(c);
    let url = urlCache.get(key);
    if (!url) { url = URL.createObjectURL(c.file); urlCache.set(key, url); }
    const meta = await probe(url);
    if (!meta) { URL.revokeObjectURL(url); continue; }
    out.push(Object.assign({}, c, {
      url, w: meta.w || c.w, h: meta.h || c.h,
      duration: meta.duration || c.duration, thumb: meta.thumb || c.thumb,
    }));
  }
  return out;
}
async function restoreProject() {
  let id = null;
  try { id = localStorage.getItem('v-last'); } catch (e) {}
  if (!id) return false;
  const rec = await readProject(id);
  if (!rec || !rec.clips || !rec.clips.length) return false;
  const clips = await hydrate(rec);
  if (!clips.length) return false;
  S.clips = clips;
  S.projectId = rec.id;
  S.projName = rec.name || 'مشروع جديد';
  S.selectedId = clips.some((c) => c.id === rec.selectedId) ? rec.selectedId : clips[0].id;
  if (rec.res && rec.res.w && rec.res.h) {
    S.res = { w: rec.res.w, h: rec.res.h };
    els.preview.width = rec.res.w;
    els.preview.height = rec.res.h;
  }
  S.overlays = await hydrateOverlays(rec);
  S.selOverlay = null;
  ovVideos.clear();
  S.overlays.forEach((o) => ovVideo(o));
  return true;
}
async function openProject(id) {
  const rec = await readProject(id);
  if (!rec) { toast('المشروع مش موجود'); return; }
  stopPlay();
  const clips = await hydrate(rec);
  S.clips = clips;
  S.projectId = rec.id;
  S.projName = rec.name || 'مشروع جديد';
  S.selectedId = clips.length ? (clips.some((c) => c.id === rec.selectedId) ? rec.selectedId : clips[0].id) : null;
  S.playhead = 0;
  if (rec.res && rec.res.w && rec.res.h) {
    S.res = { w: rec.res.w, h: rec.res.h };
    els.preview.width = rec.res.w;
    els.preview.height = rec.res.h;
  }
  if (rec.exportOpts) S.exportOpts = rec.exportOpts;
  S.overlays = await hydrateOverlays(rec);
  S.selOverlay = null;
  ovVideos.clear();
  S.overlays.forEach((o) => ovVideo(o));
  try { localStorage.setItem('v-last', S.projectId); } catch (e) {}
  showEditor();
  renderAll();
  if (clips.length) seekToProject(0);
}
function newProject() {
  stopPlay();
  S.projectId = 'p' + Date.now().toString(36);
  S.projName = 'مشروع جديد';
  S.clips = [];
  S.selectedId = null;
  S.overlays = [];
  S.selOverlay = null;
  ovVideos.clear();
  S.playhead = 0;
  S.undo = [];
  try { localStorage.setItem('v-last', S.projectId); } catch (e) {}
  showEditor();
  renderAll();
  els.fileInput.click();
}
async function duplicateProject(id) {
  const rec = await readProject(id);
  if (!rec) return;
  const copy = Object.assign({}, rec, { id: 'p' + Date.now().toString(36), name: (rec.name || 'مشروع') + ' (نسخة)', savedAt: Date.now() });
  const d = await db(); if (!d) return;
  await new Promise((res) => {
    try { const tx = d.transaction(STORE, 'readwrite'); tx.objectStore(STORE).put(copy, copy.id); tx.oncomplete = res; tx.onerror = res; } catch (e) { res(); }
  });
  renderHome();
  toast('اتنسخ المشروع');
}
async function deleteProject(id) {
  const d = await db(); if (!d) return;
  await new Promise((res) => {
    try { const tx = d.transaction(STORE, 'readwrite'); tx.objectStore(STORE).delete(id); tx.oncomplete = res; tx.onerror = res; } catch (e) { res(); }
  });
  if (S.projectId === id) {
    S.projectId = null; S.clips = []; S.selectedId = null; S.playhead = 0;
    try { localStorage.removeItem('v-last'); } catch (e) {}
    renderAll();
  }
  renderHome();
  toast('اتمسح المشروع');
}
function showHome() {
  renderHome();
  document.getElementById('homeView').hidden = false;
  document.getElementById('editView').hidden = true;
  document.getElementById('backBtn').hidden = true;
  els.exportBtn.hidden = true;
  document.getElementById('undoBtn').hidden = true;
  const pn0 = document.getElementById('projName');
  if (pn0) pn0.textContent = 'V';
}
function showEditor() {
  document.getElementById('homeView').hidden = true;
  document.getElementById('editView').hidden = false;
  document.getElementById('backBtn').hidden = false;
  els.exportBtn.hidden = false;
  document.getElementById('undoBtn').hidden = false;
  const pn = document.getElementById('projName');
  if (pn) pn.textContent = S.projName || 'مشروع جديد';
}
async function renderHome() {
  const list = (await readAll()).sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
  const box = document.getElementById('projList');
  const empty = document.getElementById('homeEmpty');
  if (!box) return;
  empty.hidden = !!list.length;
  box.innerHTML = list.map((p) => {
    const dur = (p.clips || []).reduce((a, c) => a + Math.max(0.1, (c.out - c.in) / (c.speed || 1)), 0);
    const thumb = (p.clips && p.clips[0] && p.clips[0].thumb) || '';
    const d = p.savedAt ? new Date(p.savedAt) : null;
    const when = d ? d.toLocaleDateString('ar-EG', { day: 'numeric', month: 'short' }) + ' · ' + d.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }) : '';
    return '<div class="pcard" data-id="' + p.id + '">' +
      '<div class="pcard-thumb" style="background-image:url(' + (thumb || '') + ')">' +
      ((p.clips || []).length ? '<span class="pcard-n">' + p.clips.length + '</span>' : '') + '</div>' +
      '<div class="pcard-info"><b>' + (p.name || 'مشروع') + '</b>' +
      '<span>' + fmt(dur) + ' · ' + when + '</span></div>' +
      '<div class="pcard-acts">' +
      '<button class="pcard-act" data-act="dup" data-id="' + p.id + '" aria-label="نسخ">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg></button>' +
      '<button class="pcard-act danger" data-act="del" data-id="' + p.id + '" aria-label="حذف">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg></button>' +
      '</div></div>';
  }).join('');
}
async function clearProject() {
  if (!S.projectId) return;
  const d = await db(); if (!d) return;
  await new Promise((res) => {
    try { const tx = d.transaction(STORE, 'readwrite'); tx.objectStore(STORE).delete(S.projectId); tx.oncomplete = res; tx.onerror = res; } catch (e) { res(); }
  });
}
loadFonts();
els.video.addEventListener('seeked', () => { if (S.scrubbing) drawPreview(); });
window.addEventListener('pagehide', () => { if (S.clips.length) { clearTimeout(saveT); saveProject(); } });
document.addEventListener('visibilitychange', () => { if (document.hidden && S.clips.length) saveProject(); });

/* ============ طبقات (overlays) ============ */
const ovVideos = new Map();
function ovDur(o) { return Math.max(0.1, (o.out - o.in) / (o.speed || 1)); }
function ovVideo(o) {
  let v = ovVideos.get(o.id);
  if (!v) {
    v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.crossOrigin = 'anonymous';
    v.src = o.url;
    ovVideos.set(o.id, v);
  }
  return v;
}
function activeOverlays(t) {
  return S.overlays.filter((o) => t >= o.at - 0.02 && t < o.at + ovDur(o) - 0.02);
}
function syncOverlayVideos(t, playing) {
  if (!S.overlays.length) return;
  const act = new Set(activeOverlays(t).map((o) => o.id));
  for (const o of S.overlays) {
    const v = ovVideo(o);
    if (!act.has(o.id)) { if (!v.paused) { try { v.pause(); } catch (e) {} } continue; }
    const want = clamp(t - o.at + o.in, o.in, Math.max(o.in, o.out - 0.05));
    if (playing) {
      if (Math.abs(v.currentTime - want) > 0.3) { try { v.currentTime = want; } catch (e) {} }
      if (v.paused) { try { const pr = v.play(); if (pr && pr.catch) pr.catch(() => {}); } catch (e) {} }
    } else {
      if (!v.paused) { try { v.pause(); } catch (e) {} }
      if (Math.abs(v.currentTime - want) > 0.02) { try { v.currentTime = want; } catch (e) {} }
    }
  }
}
function drawOverlays(ctx, t, W, H) {
  const list = activeOverlays(t);
  for (const o of list) {
    const v = ovVideo(o);
    if (v.readyState < 2 || !v.videoWidth) continue;
    const tr = o.transform || { scale: 100, x: 0, y: 0, rot: 0 };
    const sc = (tr.scale || 100) / 100;
    const fit = Math.min(W / v.videoWidth, H / v.videoHeight);
    const dw = v.videoWidth * fit * sc, dh = v.videoHeight * fit * sc;
    ctx.save();
    ctx.globalAlpha = o.opacity == null ? 1 : o.opacity;
    ctx.translate(W / 2 + (tr.x || 0) / 100 * W, H / 2 + (tr.y || 0) / 100 * H);
    if (tr.rot) ctx.rotate(tr.rot * Math.PI / 180);
    if (o.flipH || o.flipV) ctx.scale(o.flipH ? -1 : 1, o.flipV ? -1 : 1);
    try { ctx.drawImage(v, -dw / 2, -dh / 2, dw, dh); } catch (e) {}
    ctx.restore();
  }
}
async function importOverlays(files) {
  const list = Array.from(files || []).filter((f) => (f.type && f.type.startsWith('video/')) || /\.(mp4|mov|webm|m4v)$/i.test(f.name || ''));
  if (!list.length) { toast('اختار ملف فيديو'); return; }
  if (!S.clips.length) { toast('ضيف فيديو أساسي الأول'); return; }
  const at = clamp(S.playhead, 0, Math.max(0, totalDuration()));
  for (const f of list) {
    const url = URL.createObjectURL(f);
    const meta = await probe(url);
    if (!meta) { URL.revokeObjectURL(url); continue; }
    const o = {
      id: 'o' + Math.random().toString(36).slice(2, 9), name: f.name, url, file: f,
      at, duration: meta.duration, in: 0, out: meta.duration, speed: 1,
      w: meta.w, h: meta.h, thumb: meta.thumb, opacity: 1,
      transform: { scale: 100, x: 0, y: 0, rot: 0 },
    };
    S.overlays.push(o);
    ovVideo(o);
  }
  S.selOverlay = S.overlays[S.overlays.length - 1] ? S.overlays[S.overlays.length - 1].id : null;
  renderAll();
  toast('اتضافت طبقة');
}
function selectOverlay(id) {
  S.selOverlay = id;
  if (els.laneOver) $$('.tlo', els.laneOver).forEach((el) => el.classList.toggle('sel', el.dataset.id === id));
  syncOverlayVideos(S.playhead, false);
  drawPreview();
}
function deleteOverlay() {
  const o = S.overlays.find((x) => x.id === S.selOverlay);
  if (!o) return;
  pushUndo();
  S.overlays = S.overlays.filter((x) => x.id !== o.id);
  ovVideos.delete(o.id);
  S.selOverlay = null;
  renderAll();
  toast('اتشالت الطبقة');
}

/* ============ rendering ============ */
const FONT_FAMILIES = ['Cairo', 'Tajawal', 'Almarai', 'Amiri', 'Rubik', 'Changa', 'El Messiri', 'Reem Kufi', 'Baloo Bhaijaan 2', 'Noto Kufi Arabic', 'Noto Naskh Arabic',
  'Inter', 'Roboto', 'Poppins', 'Montserrat', 'Oswald', 'Bebas Neue', 'Playfair Display'];
function fontStack(fam) {
  return '"' + (fam || 'Cairo') + '", "Noto Sans Arabic", system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
}
function textX(tx) { return typeof tx.x === 'number' ? tx.x : 0.5; }
function textBox(ctx, tx, W, H) {
  const size = Math.round(tx.size / 100 * H);
  ctx.font = '900 ' + size + 'px ' + fontStack(tx.font);
  const lines = wrapLines(ctx, tx.text, W * 0.9);
  let maxw = 0;
  for (const l of lines) maxw = Math.max(maxw, ctx.measureText(l).width);
  const lineH = size * 1.3;
  const bh = Math.max(size, lines.length * lineH);
  const cx = textX(tx) * W, cy = tx.y * H;
  return { x: cx - maxw / 2, y: cy - bh / 2, w: maxw, h: bh, cx, cy };
}
function hitText(clip, lt, px, py) {
  if (!clip || !clip.texts) return null;
  for (let k = clip.texts.length - 1; k >= 0; k--) {
    const tx = clip.texts[k];
    if (lt < tx.start - 0.02 || lt > tx.end + 0.02) continue;
    const b = textBox(pctx, tx, S.res.w, S.res.h);
    const pad = 14;
    if (px >= b.x - pad && px <= b.x + b.w + pad && py >= b.y - pad && py <= b.y + b.h + pad) return tx;
  }
  return null;
}
async function loadFonts() {
  if (!document.fonts || !document.fonts.load) return;
  try {
    await Promise.all(FONT_FAMILIES.map((f) => document.fonts.load('900 48px "' + f + '"', 'أبجد هوز')));
  } catch (e) {}
}

function wrapLines(ctx, text, maxW) {
  const words = String(text).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const lines = [];
  let line = words[0];
  for (let i = 1; i < words.length; i++) {
    const test = line + ' ' + words[i];
    if (ctx.measureText(test).width <= maxW) line = test;
    else { lines.push(line); line = words[i]; }
  }
  lines.push(line);
  return lines;
}

function propAt(clip, key, t, def) {
  const arr = (clip && clip.kf && clip.kf[key]) || [];
  if (!arr.length) {
    const tr = clip && clip.transform;
    return tr && typeof tr[key] === 'number' ? tr[key] : def;
  }
  if (t <= arr[0].t) return arr[0].v;
  const last = arr[arr.length - 1];
  if (t >= last.t) return last.v;
  for (let i = 0; i < arr.length - 1; i++) {
    const a = arr[i], b = arr[i + 1];
    if (t >= a.t && t <= b.t) {
      const k = (t - a.t) / Math.max(1e-6, b.t - a.t);
      const e = k * k * (3 - 2 * k);
      return a.v + (b.v - a.v) * e;
    }
  }
  return def;
}

function drawFrame(ctx, video, clip, clipTime, W, H, opts) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  if (video && video.readyState >= 2 && video.videoWidth) {
    const vw = video.videoWidth, vh = video.videoHeight;
    const fit = Math.min(W / vw, H / vh);
    const dw = vw * fit, dh = vh * fit;
    const sc = propAt(clip, 'scale', clipTime, 100) / 100;
    const px = propAt(clip, 'x', clipTime, 0) / 100 * W;
    const py = propAt(clip, 'y', clipTime, 0) / 100 * H;
    const rot = propAt(clip, 'rot', clipTime, 0) * Math.PI / 180;
    const col = clip.color || { bright: 100, contrast: 100, sat: 100, temp: 0, vig: 0 };
    let filt = 'brightness(' + (col.bright / 100) + ') contrast(' + (col.contrast / 100) + ') saturate(' + (col.sat / 100) + ')';
    if (col.temp > 0) filt += ' sepia(' + (col.temp / 130) + ') saturate(' + (1 + col.temp / 180) + ')';
    else if (col.temp < 0) filt += ' hue-rotate(' + (Math.abs(col.temp) * 0.5) + 'deg) saturate(' + (1 + Math.abs(col.temp) / 240) + ')';
    ctx.save();
    ctx.translate(W / 2 + px, H / 2 + py);
    if (rot) ctx.rotate(rot);
    const fx = clip.flipH ? -1 : 1, fy = clip.flipV ? -1 : 1;
    if (sc !== 1 || fx !== 1 || fy !== 1) ctx.scale(sc * fx, sc * fy);
    const neutral = !col.temp && col.bright === 100 && col.contrast === 100 && col.sat === 100;
    if (!neutral) ctx.filter = filt;
    ctx.drawImage(video, -dw / 2, -dh / 2, dw, dh);
    if (!neutral) ctx.filter = 'none';
    ctx.restore();
    if (col.vig > 0) {
      const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.32, W / 2, H / 2, Math.max(W, H) * 0.72);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(1, 'rgba(0,0,0,' + (col.vig / 100 * 0.85).toFixed(3) + ')');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    }
  }
  if (!clip) return;
  if (opts && opts.noText) return;
  for (const tx of clip.texts) {
    if (clipTime < tx.start - 0.02 || clipTime > tx.end + 0.02) continue;
    const size = Math.round(tx.size / 100 * H);
    ctx.font = '900 ' + size + 'px ' + fontStack(tx.font);
    const txc = textX(tx) * W;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.direction = 'rtl';
    const maxW = W * 0.9;
    const lines = wrapLines(ctx, tx.text, maxW);
    const lineH = size * 1.3;
    ctx.save();
    if (tx.rot) {
      ctx.translate(txc, tx.y * H);
      ctx.rotate(tx.rot * Math.PI / 180);
      ctx.translate(-txc, -tx.y * H);
    }
    let y = tx.y * H - ((lines.length - 1) * lineH) / 2;
    for (const line of lines) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(3, size * 0.13);
      ctx.strokeStyle = 'rgba(0,0,0,.62)';
      ctx.strokeText(line, txc, y, maxW);
      ctx.fillStyle = tx.color || '#fff';
      ctx.fillText(line, txc, y, maxW);
      y += lineH;
    }
    ctx.restore();
  }
}

function drawPreview() {
  const idx = clipIndexAt(S.playhead);
  const clip = S.clips[idx];
  if (!clip) {
    pctx.fillStyle = '#000';
    pctx.fillRect(0, 0, S.res.w, S.res.h);
    return;
  }
  const local = Math.max(0, S.playhead - projectStart(idx));
  drawFrame(pctx, els.video, clip, local, S.res.w, S.res.h);
  drawOverlays(pctx, S.playhead, S.res.w, S.res.h);
  if (S.textSel) {
    const sel = clip.texts.find((t) => t.id === S.textSel);
    if (sel && local >= sel.start - 0.02 && local <= sel.end + 0.02) {
      drawTextHandles(pctx, sel, S.res.w, S.res.h);
    }
  }
}

function handleRadius(W) { return Math.max(11, W * 0.021); }

function drawTextHandles(ctx, tx, W, H) {
  const b = textBox(ctx, tx, W, H);
  const r = handleRadius(W);
  ctx.save();
  ctx.strokeStyle = 'rgba(120,140,255,.95)';
  ctx.lineWidth = Math.max(2, W / 340);
  ctx.setLineDash([7, 5]);
  ctx.strokeRect(b.x - 6, b.y - 6, b.w + 12, b.h + 12);
  ctx.setLineDash([]);
  const pts = [
    [b.x - 6, b.y - 6], [b.x + b.w + 6, b.y - 6],
    [b.x - 6, b.y + b.h + 6], [b.x + b.w + 6, b.y + b.h + 6],
  ];
  ctx.fillStyle = '#fff';
  ctx.strokeStyle = '#4f63e8';
  ctx.lineWidth = Math.max(2, W / 300);
  for (const p of pts) {
    ctx.beginPath();
    ctx.rect(p[0] - r * 0.55, p[1] - r * 0.55, r * 1.1, r * 1.1);
    ctx.fill();
    ctx.stroke();
  }
  // مقبض الدوران فوق النص
  const rx = b.cx, ry = b.y - 6 - r * 2.2;
  ctx.beginPath();
  ctx.moveTo(b.cx, b.y - 6);
  ctx.lineTo(rx, ry + r * 0.9);
  ctx.strokeStyle = 'rgba(120,140,255,.8)';
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(rx, ry, r * 0.9, 0, Math.PI * 2);
  ctx.fillStyle = '#4f63e8';
  ctx.fill();
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = Math.max(1.6, W / 420);
  ctx.beginPath();
  ctx.arc(rx, ry, r * 0.42, -0.6, Math.PI * 1.5);
  ctx.stroke();
  ctx.restore();
}

const PLAY_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor" stroke="none"/></svg>';
const PAUSE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 5h3v14H8zM14 5h3v14h-3z" fill="currentColor" stroke="none"/></svg>';

const PPS_MIN = 24, PPS_MAX = 260;
let PPS = 70;
function clipStarts() {
  const out = []; let acc = 0;
  for (const c of S.clips) { out.push(acc); acc += clipDur(c); }
  return out;
}
function tlTimeAtCenter() {
  const tl = els.tl;
  if (!tl) return 0;
  return clamp((tl.scrollLeft + tl.clientWidth / 2) / PPS, 0, Math.max(0, totalDuration()));
}
function tlScrollFor(t) {
  const tl = els.tl;
  if (!tl) return 0;
  return Math.max(0, t * PPS - tl.clientWidth / 2);
}
function placePlayhead() {
  const tl = els.tl, ph = els.playhead;
  if (!tl || !ph) return;
  const x = S.playhead * PPS - tl.scrollLeft;
  ph.style.left = x.toFixed(1) + 'px';
  ph.style.opacity = (x < -8 || x > tl.clientWidth + 8) ? '0' : '1';
}

function followPlayhead(force) {
  const tl = els.tl;
  if (!tl) return;
  if (!force && S.scrubbing) { placePlayhead(); return; }
  const x = S.playhead * PPS - tl.scrollLeft;
  const w = tl.clientWidth;
  if (force || x < w * 0.12 || x > w * 0.88) {
    tl.scrollLeft = Math.max(0, S.playhead * PPS - w / 2);
  }
  placePlayhead();
}

function timeAtX(clientX) {
  const r = els.tl.getBoundingClientRect();
  return clamp((els.tl.scrollLeft + (clientX - r.left)) / PPS, 0, Math.max(0, totalDuration()));
}

let scrubT = 0;
async function scrubTo(t) {
  const idx = clipIndexAt(t);
  if (idx < 0) { drawPreview(); return; }
  const clip = S.clips[idx];
  if (S.activeIndex !== idx) {
    await loadClip(idx);
    S.activeIndex = idx;
    els.video.playbackRate = clip.speed;
    applyGain(clip);
  }
  const local = clamp(t - projectStart(idx), 0, clipDur(clip));
  try { els.video.currentTime = clip.in + local * clip.speed; } catch (e) {}
  drawPreview();
}
function drawWaves() {
  const cvs = els.laneAudio ? els.laneAudio.querySelectorAll('canvas') : [];
  cvs.forEach((cv) => {
    const id = cv.dataset.clip;
    const c = S.clips.find((x) => x.id === id);
    if (!c) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(20, Math.round(cv.clientWidth)), h = 44;
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const pk = c.peaks;
    ctx.fillStyle = 'rgba(120,160,255,.75)';
    if (!pk || !pk.length) {
      ctx.fillStyle = 'rgba(255,255,255,.14)';
      ctx.fillRect(0, h / 2 - 1, w, 2);
      return;
    }
    const aw = audioWindow(c);
    const n = pk.length, a = aw[0] / (c.duration || 1), b = aw[1] / (c.duration || 1);
    const bars = Math.max(8, Math.floor(w / 3));
    for (let i = 0; i < bars; i++) {
      const t0 = a + (b - a) * (i / bars), t1 = a + (b - a) * ((i + 1) / bars);
      let lo = Math.floor(t0 * n), hi = Math.ceil(t1 * n);
      if (hi <= lo) hi = lo + 1;
      let m = 0;
      for (let k = lo; k < hi && k < n; k++) if (pk[k] > m) m = pk[k];
      const bh = Math.max(1, m * (h * 0.7));
      ctx.fillRect(i * 3, (h - bh) / 2, 1.8, bh);
    }
  });
}
function renderTimeline() {
  if (!els.tl) return;
  const total = totalDuration();
  const vw = els.tl.clientWidth || 320;
  els.tlInner.style.width = Math.max(vw, total * PPS + vw) + 'px';
  const step = total <= 8 ? 1 : total <= 20 ? 2 : total <= 60 ? 5 : total <= 180 ? 15 : 30;
  let rh = '';
  for (let t = 0; t <= total + step; t += step) {
    const x = t * PPS;
    rh += '<i style="left:' + x.toFixed(1) + 'px"><b>' + fmt(Math.round(t)) + '</b></i>';
  }
  els.tlRuler.innerHTML = rh;
  const st = clipStarts();
  els.laneVideo.innerHTML = S.clips.map((c, i) => {
    const w = Math.max(26, clipDur(c) * PPS);
    const thumb = c.thumb || '';
    return '<div class="tlc' + (c.id === S.selectedId ? ' sel' : '') + '" data-id="' + c.id + '" style="left:' + (st[i] * PPS).toFixed(1) + 'px;width:' + w.toFixed(1) + 'px">' +
      '<div class="tlc-strip" style="background-image:url(' + thumb + ')"></div>' +
      '<span class="tlc-name">' + (c.name || '') + '</span>' +
      '<i class="th l" data-trim="in" data-id="' + c.id + '"></i><i class="th r" data-trim="out" data-id="' + c.id + '"></i></div>';
  }).join('');
  els.laneAudio.innerHTML = S.clips.map((c, i) => {
    const w = Math.max(26, clipDur(c) * PPS);
    return '<div class="tla' + (c.id === S.selectedId ? ' sel' : '') + '" data-id="' + c.id + '" style="left:' + (st[i] * PPS).toFixed(1) + 'px;width:' + w.toFixed(1) + 'px">' +
      '<canvas data-clip="' + c.id + '"></canvas>' +
      '<i class="th aud l" data-trim="audioIn" data-id="' + c.id + '"></i><i class="th aud r" data-trim="audioOut" data-id="' + c.id + '"></i></div>';
  }).join('');
  renderTextLane();
  renderOverLane();
  drawWaves();
  followPlayhead();
  placePlayhead();
}

function renderOverLane() {
  const lane = els.laneOver;
  if (!lane) return;
  lane.classList.toggle('on', S.overlays.length > 0);
  lane.innerHTML = S.overlays.map((o) => {
    const left = o.at * PPS, w = Math.max(22, ovDur(o) * PPS);
    return '<div class="tlo' + (o.id === S.selOverlay ? ' sel' : '') + '" data-id="' + o.id + '" style="left:' + left.toFixed(1) + 'px;width:' + w.toFixed(1) + 'px"><span></span></div>';
  }).join('');
  $$('.tlo', lane).forEach((el) => {
    const o = S.overlays.find((x) => x.id === el.dataset.id);
    if (o) el.querySelector('span').textContent = o.name || 'طبقة';
  });
}

function renderTextLane() {
  const lane = els.laneText;
  if (!lane) return;
  let out = '';
  S.clips.forEach((cl, i) => {
    const base = projectStart(i);
    (cl.texts || []).forEach((tx) => {
      const left = (base + tx.start) * PPS;
      const w = Math.max(16, (tx.end - tx.start) * PPS);
      out += '<div class="tlt' + (tx.id === S.textSel ? ' sel' : '') + '" data-clip="' + cl.id + '" data-tx="' + tx.id + '"' +
        ' style="left:' + left.toFixed(1) + 'px;width:' + w.toFixed(1) + 'px"><i class="l"></i><span></span><i class="r"></i></div>';
    });
  });
  lane.innerHTML = out;
  $$('.tlt', lane).forEach((el) => {
    const cl = S.clips.find((x) => x.id === el.dataset.clip);
    const tx = cl && cl.texts.find((t) => t.id === el.dataset.tx);
    if (tx) el.querySelector('span').textContent = tx.text;
  });
}

function layoutTextLane() {
  if (!els.laneText) return;
  $$('.tlt', els.laneText).forEach((el) => {
    const cl = S.clips.find((x) => x.id === el.dataset.clip);
    const tx = cl && cl.texts.find((t) => t.id === el.dataset.tx);
    if (!tx) return;
    const base = projectStart(S.clips.indexOf(cl));
    el.style.left = ((base + tx.start) * PPS).toFixed(1) + 'px';
    el.style.width = Math.max(16, (tx.end - tx.start) * PPS).toFixed(1) + 'px';
  });
}

function updateTimeUI() {
  const total = totalDuration();
  els.timeLabel.textContent = fmt(S.playhead) + ' / ' + fmt(total);
  placePlayhead();
}

function updatePlayUI() {
  els.playBtn.innerHTML = S.playing ? PAUSE_SVG : PLAY_SVG;
}

function fitPreview() {
  const host = els.preview.parentElement;
  if (!host) return;
  const box = host.getBoundingClientRect();
  if (box.width < 1 || box.height < 1) return; // المسرح مخفي لسه — منكتبش مقاس غلط
  const ar = (S.res.w || 9) / (S.res.h || 16);
  let w = box.width - 24, h = w / ar;
  if (h > box.height - 24) { h = box.height - 24; w = h * ar; }
  els.preview.style.width = Math.max(80, Math.round(w)) + 'px';
  els.preview.style.height = Math.max(80, Math.round(h)) + 'px';
}

function renderAll() {
  renderTimeline();
  updateTimeUI();
  updatePlayUI();
  els.exportBtn.disabled = !S.clips.length || S.exporting;
  els.empty.style.display = S.clips.length ? 'none' : 'grid';
  const toolsEl = document.getElementById('tools');
  if (toolsEl) toolsEl.classList.toggle('dim', !S.clips.length);
  drawPreview();
  fitPreview();
  if (S.clips.length) scheduleSave();
}

function selectClip(id) {
  S.selectedId = id;
  S.selOverlay = null;
  if (S.multi.length && !S.multi.includes(id)) { S.multi = []; paintMulti(); }
  if (els.laneOver) $$('.tlo', els.laneOver).forEach((el) => el.classList.remove('sel'));
  if (els.laneVideo) $$('.tlc', els.laneVideo).forEach((el) => el.classList.toggle('sel', el.dataset.id === id));
  if (els.laneAudio) $$('.tla', els.laneAudio).forEach((el) => el.classList.toggle('sel', el.dataset.id === id));
}

/* ============ drag reorder ============ */
function startDrag(ev, el, index) {
  if (S.exporting) return;
  const startX = ev.clientX;
  const cardW = el.getBoundingClientRect().width + 8;
  let moved = false;
  el.setPointerCapture && el.setPointerCapture(ev.pointerId);
  const move = (e) => {
    const dx = e.clientX - startX;
    if (!moved && Math.abs(dx) > 12) { moved = true; el.classList.add('dragging'); }
    if (moved) el.style.transform = 'translateX(' + dx + 'px)';
  };
  const up = (e) => {
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', up);
    el.removeEventListener('pointercancel', up);
    el.style.transform = '';
    el.classList.remove('dragging');
    if (!moved) return;
    const shift = Math.round((e.clientX - startX) / cardW);
    const to = clamp(index + shift, 0, S.clips.length - 1);
    if (to !== index) {
      pushUndo();
      const [c] = S.clips.splice(index, 1);
      S.clips.splice(to, 0, c);
      renderAll();
      toast('اتغيّر الترتيب');
    }
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
}

/* ============ undo ============ */
function pushUndo() {
  scheduleSave();
  S.undo.push(JSON.stringify(S.clips.map((c) => ({
    id: c.id, name: c.name, url: c.url, duration: c.duration, w: c.w, h: c.h, thumb: c.thumb,
    in: c.in, out: c.out, speed: c.speed, volume: c.volume, muted: c.muted,
    texts: JSON.parse(JSON.stringify(c.texts || [])), peaks: c.peaks || null,
    transform: { scale: 100, x: 0, y: 0, rot: 0, ...(c.transform || {}) },
    kf: JSON.parse(JSON.stringify(c.kf || { scale: [], x: [], y: [], rot: [] })),
    color: { bright: 100, contrast: 100, sat: 100, temp: 0, vig: 0, ...(c.color || {}) },
    flipH: !!c.flipH, flipV: !!c.flipV,
  }))));
  if (S.undo.length > 30) S.undo.shift();
}
function doUndo() {
  const snap = S.undo.pop();
  if (!snap) { toast('مفيش حاجة أتراجع عنها'); return; }
  S.clips = JSON.parse(snap);
  if (!S.clips.find((c) => c.id === S.selectedId)) S.selectedId = S.clips[0] ? S.clips[0].id : null;
  seekToProject(clamp(S.playhead, 0, totalDuration()));
  renderAll();
  toast('رجعت خطوة');
}

/* ============ playback ============ */
let playToken = 0;

async function loadClip(i) {
  const clip = S.clips[i];
  if (!clip) return false;
  if (els.video.dataset.clipId === clip.id) return true;
  if (els.video.dataset.srcKey && els.video.dataset.srcKey === clipSrcKey(clip) && els.video.readyState >= 2) {
    els.video.dataset.clipId = clip.id;
    return true;
  }
  if (els.video.src && els.video.src === clip.url && els.video.readyState >= 2) {
    els.video.dataset.clipId = clip.id;
    return true;
  }
  els.video.src = clip.url;
  els.video.dataset.srcKey = clipSrcKey(clip);
  els.video.dataset.clipId = clip.id;
  els.video.load();
  await once(els.video, 'loadeddata', 12000);
  return true;
}

async function seekVideo(t) {
  if (!isFinite(t)) return;
  if (Math.abs(els.video.currentTime - t) < 0.006) return;
  const p = once(els.video, 'seeked', 5000);
  try { els.video.currentTime = t; } catch (e) { return; }
  await p;
}

async function playFrom(pt) {
  if (!S.clips.length || S.exporting) return;
  ensureAudio();
  if (audioCtx && audioCtx.state === 'suspended') { try { await audioCtx.resume(); } catch (e) {} }
  if (monitorGain) monitorGain.gain.value = 1;
  const token = ++playToken;
  S.playing = true;
  updatePlayUI();
  let idx = clipIndexAt(pt);
  if (idx < 0) idx = 0;
  const clip = S.clips[idx];
  const local = Math.max(0, pt - projectStart(idx));
  await loadClip(idx);
  if (token !== playToken) return;
  S.activeIndex = idx;
  els.video.playbackRate = clip.speed;
  els.video.muted = false;
  applyGain(clip);
  await seekVideo(clip.in + local * clip.speed);
  if (token !== playToken) return;
  S.playhead = pt;
  try { await els.video.play(); } catch (e) {}
  loop(token);
}

function loop(token) {
  if (token !== playToken || !S.playing) return;
  const clip = S.clips[S.activeIndex];
  if (!clip) { stopPlay(); return; }
  const ct = els.video.currentTime;
  if (ct >= clip.out - 0.04 || els.video.ended) {
    const next = S.activeIndex + 1;
    if (next < S.clips.length && canFlow(clip, S.clips[next])) {
      const nc = S.clips[next];
      S.activeIndex = next;
      els.video.dataset.clipId = nc.id;
      els.video.playbackRate = nc.speed;
      applyGain(nc);
      S.playhead = projectStart(next) + Math.max(0, (ct - nc.in) / nc.speed);
      gateAudio(nc, Math.max(0, (ct - nc.in) / nc.speed));
      drawPreview();
      updateTimeUI();
      requestAnimationFrame(() => loop(token));
      return;
    }
    if (next < S.clips.length) { advance(next, token); return; }
    S.playhead = totalDuration();
    stopPlay();
    drawPreview();
    return;
  }
  S.playhead = projectStart(S.activeIndex) + (ct - clip.in) / clip.speed;
  if (clip.out - ct < 2) prefetchNext(S.activeIndex);
  gateAudio(clip, (ct - clip.in) / clip.speed);
  syncOverlayVideos(S.playhead, true);
  drawPreview();
  updateTimeUI();
  requestAnimationFrame(() => loop(token));
}

function clipSrcKey(c) {
  if (!c) return '';
  const f = c.file;
  if (f && typeof f.size === 'number') return 'f:' + (f.name || '') + ':' + f.size + ':' + (f.lastModified || 0);
  return 'u:' + (c.url || '');
}
function canFlow(a, b) {
  if (!a || !b || b.ended) return false;
  if (Math.abs(b.in - a.out) >= 0.12) return false;
  return clipSrcKey(a) === clipSrcKey(b);
}

let preV = null;
function prefetchNext(i) {
  const cur = S.clips[i], nc = S.clips[i + 1];
  if (!cur || !nc) return;
  if (nc.url === cur.url) return;
  if (!preV) {
    preV = document.createElement('video');
    preV.muted = true;
    preV.playsInline = true;
    preV.preload = 'auto';
  }
  if (preV.dataset.url !== nc.url) {
    preV.dataset.url = nc.url;
    preV.src = nc.url;
    try { preV.load(); } catch (e) {}
  }
}

async function advance(i, token) {
  const clip = S.clips[i];
  await loadClip(i);
  if (token !== playToken) return;
  S.activeIndex = i;
  els.video.playbackRate = clip.speed;
  applyGain(clip);
  await seekVideo(clip.in);
  if (token !== playToken) return;
  S.playhead = projectStart(i);
  try { await els.video.play(); } catch (e) {}
  requestAnimationFrame(() => loop(token));
}

function stopPlay() {
  S.playing = false;
  playToken++;
  try { els.video.pause(); } catch (e) {}
  updatePlayUI();
}

async function seekToProject(t) {
  stopPlay();
  S.playhead = clamp(t, 0, Math.max(0.01, totalDuration()));
  const idx = clipIndexAt(S.playhead);
  if (idx >= 0) {
    const clip = S.clips[idx];
    if (S.selectedId !== clip.id) {
      S.selectedId = clip.id;
      if (els.laneVideo) $$('.tlc', els.laneVideo).forEach((el) => el.classList.toggle('sel', el.dataset.id === clip.id));
    }
    await loadClip(idx);
    S.activeIndex = idx;
    els.video.playbackRate = clip.speed;
    applyGain(clip);
    await seekVideo(clip.in + (S.playhead - projectStart(idx)) * clip.speed);
  }
  syncOverlayVideos(S.playhead, false);
  drawPreview();
  updateTimeUI();
}

/* ============ edit actions ============ */
function requireClip() {
  const c = selectedClip();
  if (!c) { toast('اختار مقطع الأول'); return null; }
  return c;
}

function splitKf(clip, local, side) {
  const tr = clip.transform || {};
  const out = {};
  for (const k of ['scale', 'x', 'y', 'rot']) {
    const arr = (clip.kf && clip.kf[k]) || [];
    if (!arr.length) { out[k] = []; continue; }
    const vCut = propAt(clip, k, local, typeof tr[k] === 'number' ? tr[k] : 0);
    if (side === 'left') {
      const pts = arr.filter((p) => p.t < local - 1e-6).map((p) => ({ t: p.t, v: p.v }));
      if (arr.some((p) => p.t >= local - 1e-6)) pts.push({ t: Math.min(local, arr[arr.length - 1].t), v: vCut });
      out[k] = pts;
    } else {
      const pts = arr.filter((p) => p.t > local + 1e-6).map((p) => ({ t: p.t - local, v: p.v }));
      if (arr.some((p) => p.t <= local + 1e-6)) pts.unshift({ t: 0, v: vCut });
      out[k] = pts;
    }
  }
  return out;
}

function splitAtPlayhead() {
  if (!S.clips.length) return;
  const idx = clipIndexAt(S.playhead);
  const c = S.clips[idx];
  if (!c) return;
  S.selectedId = c.id;
  const local = S.playhead - projectStart(idx);
  if (local < 0.15 || local > clipDur(c) - 0.15) { toast('حرّك المؤشر جوه المقطع'); return; }
  const cutSrc = c.in + local * c.speed;
  pushUndo();
  const kfL = splitKf(c, local, 'left');
  const kfR = splitKf(c, local, 'right');
  const right = {
    ...c, id: uid(), in: cutSrc, out: c.out, kf: kfR,
    texts: c.texts.filter((t) => t.end > local).map((t) => ({ ...t, id: uid(), start: Math.max(0, t.start - local), end: t.end - local })),
  };
  c.out = cutSrc;
  c.kf = kfL;
  c.texts = c.texts.filter((t) => t.start < local).map((t) => ({ ...t, end: Math.min(t.end, local) }));
  S.clips.splice(idx + 1, 0, right);
  S.selectedId = right.id;
  renderAll();
  toast('اتقسم');
}

function toggleMulti(id) {
  const i = S.multi.indexOf(id);
  if (i >= 0) S.multi.splice(i, 1); else S.multi.push(id);
  paintMulti();
}
function paintMulti() {
  if (!els.laneVideo) return;
  $$('.tlc', els.laneVideo).forEach((el) => el.classList.toggle('multi', S.multi.includes(el.dataset.id)));
  const btn = $('.tlbtn[data-tl="merge"]');
  if (btn) btn.classList.toggle('on', S.multi.length >= 2);
}
function clearMulti() {
  if (!S.multi.length) return;
  S.multi = [];
  paintMulti();
}

async function mergeSelected() {
  if (S.exporting) return;
  let ids = S.multi.slice();
  if (ids.length < 2) {
    const c = selectedClip();
    if (!c) { toast('اختار مقطعين أو أكتر'); return; }
    const i = S.clips.indexOf(c);
    if (i < 0 || i >= S.clips.length - 1) { toast('مفيش مقطع بعديه'); return; }
    ids = [c.id, S.clips[i + 1].id];
  }
  const list = S.clips.filter((c) => ids.includes(c.id));
  if (list.length < 2) { toast('اختار مقطعين على الأقل'); return; }
  const firstIdx = S.clips.indexOf(list[0]);
  const contiguous = list.every((c, k) => S.clips.indexOf(c) === firstIdx + k);
  const sameSrc = list.every((c) => c.url === list[0].url && c.speed === list[0].speed);
  const joins = list.every((c, k) => k === 0 || Math.abs(list[k - 1].out - c.in) < 0.05);

  // المسار السريع: نفس الملف ومتقسم — دمج بدون إعادة ترميز
  if (contiguous && sameSrc && joins) {
    pushUndo();
    const first = list[0];
    const last = list[list.length - 1];
    first.out = last.out;
    first.texts = [].concat(...list.map((c) => c.texts || []));
    first.kf = list[0].kf || { scale: [], x: [], y: [], rot: [] };
    const keep = new Set(list.map((c) => c.id));
    S.clips = S.clips.filter((c) => !keep.has(c.id) || c === first);
    S.selectedId = first.id;
    clearMulti();
    renderAll();
    seekToProject(projectStart(S.clips.indexOf(first)));
    toast('اتدمجوا في مقطع واحد');
    return;
  }

  // إعادة ترميز: نصدّر المقاطع المختارة كملف واحد
  const W = S.res.w, H = S.res.h;
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { alpha: false });
  ensureAudio();
  if (audioCtx && audioCtx.state === 'suspended') { try { await audioCtx.resume(); } catch (e) {} }
  busyStart('بدمج المقاطع…');
  const pick = pickMime();
  const stream = canvas.captureStream(30);
  const hasAudio = list.some((c) => !c.muted && c.volume > 0);
  if (hasAudio && streamDest) streamDest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
  const opts = { videoBitsPerSecond: 6000000 };
  if (hasAudio) opts.audioBitsPerSecond = 128000;
  if (pick.mime) opts.mimeType = pick.mime;
  const rec = new MediaRecorder(stream, opts);
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  const stopped = new Promise((r) => { rec.onstop = r; });
  rec.start(200);
  const total = list.reduce((a2, c) => a2 + clipDur(c), 0);
  let done = 0;
  try {
    for (const clip of list) {
      if (S.cancelExport) break;
      await loadClip(S.clips.indexOf(clip));
      els.video.muted = false;
      els.video.playbackRate = clip.speed;
      applyGain(clip);
      await seekVideo(clip.in);
      try { await els.video.play(); } catch (e) {}
      const len = clipDur(clip);
      await new Promise((resolve) => {
        const step = () => {
          if (S.cancelExport) { resolve(); return; }
          const tClip = Math.max(0, (els.video.currentTime - clip.in) / clip.speed);
          drawFrame(ctx, els.video, clip, tClip, W, H);
          busySet(clamp((done + Math.min(tClip, len)) / total, 0, 1));
          if (tClip >= len - 0.02 || els.video.ended) { resolve(); return; }
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
      els.video.pause();
      done += len;
    }
    await sleep(180);
    if (rec.state !== 'inactive') rec.stop();
    await stopped;
  } catch (e) {
    try { if (rec.state !== 'inactive') rec.stop(); } catch (e2) {}
  }
  if (S.cancelExport || !chunks.length) { busyEnd(); toast('اتلغى الدمج'); return; }
  const blob = new Blob(chunks, { type: rec.mimeType || 'video/webm' });
  const file = new File([blob], 'merged-' + Date.now() + '.' + extFor(rec.mimeType || 'video/webm'), { type: blob.type });
  const url = URL.createObjectURL(file);
  const meta = await probe(url);
  if (!meta) { busyEnd(); toast('مش قادر أجهّز الملف المدموج'); return; }
  pushUndo();
  const merged = {
    id: uid(), name: 'مدموج (' + list.length + ')', url, file,
    duration: meta.duration, w: meta.w, h: meta.h, thumb: meta.thumb,
    in: 0, out: meta.duration, speed: 1, volume: 1, muted: false, texts: [], peaks: null,
    transform: { scale: 100, x: 0, y: 0, rot: 0 }, kf: { scale: [], x: [], y: [], rot: [] },
    color: { bright: 100, contrast: 100, sat: 100, temp: 0, vig: 0 },
  };
  const keep = new Set(list.map((c) => c.id));
  const insertAt = S.clips.indexOf(list[0]);
  S.clips = S.clips.filter((c) => !keep.has(c.id));
  S.clips.splice(Math.min(insertAt, S.clips.length), 0, merged);
  S.selectedId = merged.id;
  analyzeAudio(file).then((pk) => { if (pk) { merged.peaks = pk; renderTimeline(); } });
  clearMulti();
  busyEnd();
  renderAll();
  seekToProject(projectStart(S.clips.indexOf(merged)));
  toast('اتعمل الدمج');
}

function deleteClip() {
  if (S.selOverlay && S.overlays.some((o) => o.id === S.selOverlay)) { deleteOverlay(); return; }
  const c = requireClip();
  if (!c) return;
  pushUndo();
  const idx = S.clips.indexOf(c);
  S.clips.splice(idx, 1);
  S.selectedId = S.clips[Math.min(idx, S.clips.length - 1)] ? S.clips[Math.min(idx, S.clips.length - 1)].id : null;
  seekToProject(clamp(S.playhead, 0, totalDuration()));
  renderAll();
  toast('اتحذف');
}

function duplicateClip() {
  const c = requireClip();
  if (!c) return;
  pushUndo();
  const idx = S.clips.indexOf(c);
  const copy = { ...c, id: uid(), texts: c.texts.map((t) => ({ ...t, id: uid() })) };
  S.clips.splice(idx + 1, 0, copy);
  S.selectedId = copy.id;
  renderAll();
  toast('اتكرر');
}

function moveClipBy(dir) {
  const c = requireClip();
  if (!c) return;
  const idx = S.clips.indexOf(c);
  const to = idx + dir;
  if (to < 0 || to >= S.clips.length) return;
  pushUndo();
  S.clips.splice(idx, 1);
  S.clips.splice(to, 0, c);
  renderAll();
}

/* ============ sheets ============ */
function openSheet(id) {
  closeSheets();
  const s = $(id);
  if (s) s.classList.add('open');
}
function closeSheets() {
  $$('.sheet.open, .modal.open').forEach((s) => s.classList.remove('open'));
}

/* --- trim --- */
let trimTarget = null;
function openTrim() {
  const c = requireClip();
  if (!c) return;
  trimTarget = c;
  const d = c.duration;
  const inR = $('#trimIn'), outR = $('#trimOut');
  inR.min = 0; inR.max = d; inR.value = c.in;
  outR.min = 0; outR.max = d; outR.value = c.out;
  syncTrimLabels();
  openSheet('#sheetTrim');
}
function syncTrimLabels() {
  const c = trimTarget;
  if (!c) return;
  const inV = parseFloat($('#trimIn').value);
  const outV = parseFloat($('#trimOut').value);
  $('#trimInLbl').textContent = fmtP(inV);
  $('#trimOutLbl').textContent = fmtP(outV);
  $('#trimDurLbl').textContent = fmt(Math.max(0, (outV - inV) / c.speed));
}
function applyTrimLive() {
  const c = trimTarget;
  if (!c) return;
  let inV = parseFloat($('#trimIn').value);
  let outV = parseFloat($('#trimOut').value);
  if (outV - inV < 0.2) { outV = Math.min(c.duration, inV + 0.2); $('#trimOut').value = outV; }
  if (outV - inV < 0.2) { inV = Math.max(0, outV - 0.2); $('#trimIn').value = inV; }
  c.in = inV; c.out = outV;
  c.texts = c.texts.map((t) => ({ ...t, start: Math.min(t.start, clipDur(c)), end: Math.min(t.end, clipDur(c)) }));
  syncTrimLabels();
  renderTimeline();
  updateTimeUI();
  const idx = S.clips.indexOf(c);
  seekToProject(projectStart(idx) + 0.01);
}

/* --- text --- */
let textTarget = null;
let textEdit = { y: 0.5, color: '#ffffff', font: 'Cairo' };
let textMode = 'add';

function openText() {
  const c = requireClip();
  if (!c) return;
  textTarget = c;
  textMode = 'add';
  const d = clipDur(c);
  const titleEl = $('#textSheetTitle');
  if (titleEl) titleEl.textContent = 'نص';
  $('#textApply').hidden = false;
  const delBtn0 = $('#textDelete');
  if (delBtn0) delBtn0.hidden = true;
  $('#textInput').value = '';
  const sR = $('#textStart'), eR = $('#textEnd');
  sR.min = 0; sR.max = d.toFixed(2); sR.value = 0;
  eR.min = 0; eR.max = d.toFixed(2); eR.value = d.toFixed(2);
  syncTextLabels();
  renderTextList();
  openSheet('#sheetText');
}
function openTextEdit(tx) {
  const cl = S.clips.find((x) => (x.texts || []).some((t) => t.id === tx.id));
  if (!cl) return;
  const idx = S.clips.indexOf(cl);
  textTarget = cl;
  textMode = 'edit';
  S.textSel = tx.id;
  S.selectedId = cl.id;
  const d = clipDur(cl);
  const sR = $('#textStart'), eR = $('#textEnd');
  sR.min = 0; sR.max = d.toFixed(2); sR.value = Math.min(tx.start, d).toFixed(2);
  eR.min = 0; eR.max = d.toFixed(2); eR.value = Math.min(tx.end, d).toFixed(2);
  $('#textInput').value = tx.text;
  $('#textSize').value = tx.size;
  textEdit = { y: tx.y, color: tx.color, font: tx.font || 'Cairo' };
  $$('#textPos button').forEach((b) => b.classList.toggle('on', Math.abs(parseFloat(b.dataset.y) - tx.y) < 0.12));
  $$('#textColor button').forEach((b) => b.classList.toggle('on', b.dataset.color === tx.color));
  $$('#fontList button').forEach((b) => b.classList.toggle('on', b.dataset.font === (tx.font || 'Cairo')));
  const cpE = $('#textColorPick');
  if (cpE && /^#[0-9a-f]{6}$/i.test(tx.color || '')) cpE.value = tx.color;
  const titleEl = $('#textSheetTitle');
  if (titleEl) titleEl.textContent = 'تعديل النص';
  $('#textApply').hidden = true;
  const delBtn = $('#textDelete');
  if (delBtn) delBtn.hidden = false;
  syncTextLabels();
  renderTextList();
  openSheet('#sheetText');
  seekToProject(projectStart(idx) + Math.max(0, Math.min(tx.start + 0.02, clipDur(cl) - 0.02)));
  renderTextLane();
  drawPreview();
}

function syncTextLabels() {
  $('#textStartLbl').textContent = fmtP(parseFloat($('#textStart').value));
  $('#textEndLbl').textContent = fmtP(parseFloat($('#textEnd').value));
  $('#textSizeLbl').textContent = $('#textSize').value;
}
function renderTextList() {
  const list = $('#textList');
  list.innerHTML = '';
  if (!textTarget) return;
  textTarget.texts.forEach((t) => {
    const el = document.createElement('div');
    el.className = 'text-item' + (t.id === S.textSel ? ' sel' : '');
    el.innerHTML = '<span></span><button>حذف</button>';
    el.querySelector('span').textContent = t.text;
    el.querySelector('span').style.fontFamily = fontStack(t.font);
    el.addEventListener('click', (ev) => {
      if (ev.target.tagName === 'BUTTON') return;
      selectText(t);
      openTextEdit(t);
    });
    el.querySelector('button').addEventListener('click', () => {
      pushUndo();
      textTarget.texts = textTarget.texts.filter((x) => x.id !== t.id);
      if (S.textSel === t.id) S.textSel = null;
      renderTextList();
      renderTimeline();
      drawPreview();
    });
    list.appendChild(el);
  });
}
function selectText(t) {
  S.textSel = t.id;
  textEdit = { y: t.y, color: t.color, font: t.font || 'Cairo' };
  $('#textSize').value = t.size;
  $('#textSizeLbl').textContent = t.size;
  $$('#textPos button').forEach((b) => b.classList.toggle('on', Math.abs(parseFloat(b.dataset.y) - t.y) < 0.12));
  $$('#textColor button').forEach((b) => b.classList.toggle('on', b.dataset.color === t.color));
  const cpSel = $('#textColorPick');
  if (cpSel && /^#[0-9a-f]{6}$/i.test(t.color || '')) cpSel.value = t.color;
  $$('#fontList button').forEach((b) => b.classList.toggle('on', b.dataset.font === (t.font || 'Cairo')));
  renderTextList();
  renderTextLane();
  drawPreview();
}

function styleSelected(key, val) {
  if (!S.textSel) return false;
  const c = textTarget || selectedClip();
  const t = c && c.texts.find((x) => x.id === S.textSel);
  if (!t) return false;
  t[key] = val;
  scheduleSave();
  renderTextLane();
  drawPreview();
  return true;
}

function addText() {
  const c = textTarget;
  if (!c) return;
  const text = $('#textInput').value.trim();
  if (!text) { toast('اكتب النص'); return; }
  const d = clipDur(c);
  let s = parseFloat($('#textStart').value);
  let e = parseFloat($('#textEnd').value);
  if (e <= s) e = Math.min(d, s + 1);
  pushUndo();
  c.texts.push({
    id: uid(), text, size: parseFloat($('#textSize').value),
    color: textEdit.color, y: textEdit.y, x: 0.5, font: textEdit.font, start: s, end: e,
  });
  $('#textInput').value = '';
  renderTextList();
  renderTimeline();
  const idx = S.clips.indexOf(c);
  seekToProject(projectStart(idx) + s + 0.05);
  toast('اتضاف النص');
}

/* --- معالجة: عكس + تجميد إطار --- */
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function busyStart(title) {
  S.exporting = true;
  S.cancelExport = false;
  const t = $('#expTitle');
  if (t) t.textContent = title;
  $('#expFill').style.width = '0%';
  $('#expPct').textContent = '0%';
  openSheet('#exportModal');
  els.exportBtn.disabled = true;
}

function busySet(pct) {
  $('#expFill').style.width = Math.round(pct * 100) + '%';
  $('#expPct').textContent = Math.round(pct * 100) + '%';
}

function busyEnd() {
  S.exporting = false;
  S.cancelExport = false;
  closeSheets();
  const t = $('#expTitle');
  if (t) t.textContent = 'جاري التصدير…';
  els.exportBtn.disabled = !S.clips.length;
}

function evenSize(w, h, cap) {
  const k = Math.min(1, (cap || 1080) / Math.max(w, h));
  let W = Math.round(w * k), H = Math.round(h * k);
  W -= W % 2; H -= H % 2;
  return { W: Math.max(2, W), H: Math.max(2, H) };
}

function recordCanvas(canvas, fps, audioTrack, drawLoop) {
  const stream = canvas.captureStream(fps);
  if (audioTrack) stream.addTrack(audioTrack);
  const pick = pickMime();
  const opts = { videoBitsPerSecond: 6000000 };
  if (audioTrack) opts.audioBitsPerSecond = 128000;
  if (pick.mime) opts.mimeType = pick.mime;
  const rec = new MediaRecorder(stream, opts);
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  const stopped = new Promise((res) => { rec.onstop = res; });
  rec.start(200);
  return drawLoop().then(async () => {
    await sleep(160);
    rec.stop();
    await stopped;
    if (audioTrack) { try { audioTrack.stop(); } catch (e) {} }
    return new Blob(chunks, { type: rec.mimeType || 'video/webm' });
  });
}

async function reversedAudioTrack(clip) {
  try {
    ensureAudio();
    if (!audioCtx || clip.muted || clip.volume <= 0) return null;
    const res = await fetch(clip.url);
    const raw = await res.arrayBuffer();
    const buf = await audioCtx.decodeAudioData(raw);
    const sr = buf.sampleRate;
    const s0 = Math.max(0, Math.floor(clip.in * sr));
    const s1 = Math.min(buf.length, Math.floor(clip.out * sr));
    const n = Math.max(1, s1 - s0);
    const rev = audioCtx.createBuffer(buf.numberOfChannels, n, sr);
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      const src = buf.getChannelData(ch), dst = rev.getChannelData(ch);
      for (let i = 0; i < n; i++) dst[i] = src[s1 - 1 - i];
    }
    const dest = audioCtx.createMediaStreamDestination();
    const gain = audioCtx.createGain();
    gain.gain.value = clip.volume;
    const src2 = audioCtx.createBufferSource();
    src2.buffer = rev;
    src2.connect(gain);
    gain.connect(dest);
    src2.start();
    return dest.stream.getAudioTracks()[0];
  } catch (e) { return null; }
}

function seekOtherVideo(v, t) {
  return new Promise((res) => {
    let done = false;
    const fin = () => { if (done) return; done = true; v.removeEventListener('seeked', fin); res(); };
    v.addEventListener('seeked', fin);
    setTimeout(fin, 1200);
    try { v.currentTime = t; } catch (e) { fin(); }
  });
}

async function grabFrames(clip, fps, W, H, onProgress) {
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = clip.url;
  await once(v, 'loadedmetadata', 12000);
  await seekOtherVideo(v, clip.in);
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const cx = cv.getContext('2d', { alpha: false });
  const frames = [];
  const limit = Math.min(1200, Math.max(4, Math.round((clip.out - clip.in) * 30)));
  return new Promise((resolve) => {
    let finished = false;
    const fin = () => {
      if (finished) return;
      finished = true;
      try { v.pause(); } catch (e) {}
      resolve(frames);
    };
    const grab = () => {
      if (finished) return;
      try { cx.drawImage(v, 0, 0, W, H); frames.push(cv.toDataURL('image/jpeg', 0.9)); } catch (e) {}
      onProgress(frames.length);
      if (v.currentTime >= clip.out - 0.03 || frames.length >= limit) { fin(); return; }
      if (typeof v.requestVideoFrameCallback === 'function') v.requestVideoFrameCallback(grab);
      else setTimeout(grab, 1000 / fps);
    };
    v.play().then(() => {
      if (typeof v.requestVideoFrameCallback === 'function') v.requestVideoFrameCallback(grab);
      else setTimeout(grab, 1000 / fps);
    }).catch(fin);
    setTimeout(fin, Math.min(60000, (clip.out - clip.in) * 1000 * 2 + 5000));
  });
}

function loadImage(src) {
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => res(null);
    img.src = src;
  });
}

async function reverseClip() {
  const c = selectedClip();
  if (!c) { toast('اختار مقطع الأول'); return; }
  if (S.exporting) return;
  const idx = S.clips.indexOf(c);
  const dur = Math.max(0.2, clipDur(c));
  const { W, H } = evenSize(c.w || S.res.w, c.h || S.res.h, 1080);
  const fps = 30;
  busyStart('بقلب المقطع…');
  const frames = await grabFrames(c, fps, W, H, (n) => busySet(Math.min(0.5, n / (dur * 30) * 0.5)));
  if (S.cancelExport || frames.length < 2) { busyEnd(); toast('اتلغى العكس'); return; }
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { alpha: false });
  const audioTrack = await reversedAudioTrack(c);
  const step = dur / frames.length;
  const blob = await recordCanvas(canvas, fps, audioTrack, async () => {
    const t0 = performance.now();
    for (let i = 0; i < frames.length; i++) {
      if (S.cancelExport) break;
      const img = await loadImage(frames[frames.length - 1 - i]);
      if (img) ctx.drawImage(img, 0, 0, W, H);
      busySet(0.5 + 0.5 * (i / frames.length));
      const wait = t0 + i * step * 1000 - performance.now();
      if (wait > 0) await sleep(wait);
    }
  });
  if (S.cancelExport || !blob || !blob.size) { busyEnd(); toast('اتلغى العكس'); return; }
  const file = new File([blob], 'reverse-' + (c.name || 'clip'), { type: blob.type });
  const url = URL.createObjectURL(file);
  const meta = await probe(url);
  if (!meta) { busyEnd(); toast('مش قادر أجهّز المقطع المعكوس'); return; }
  pushUndo();
  const nc = {
    id: uid(), name: 'عكس — ' + (c.name || ''), url, file,
    duration: meta.duration, w: meta.w, h: meta.h, thumb: meta.thumb,
    in: 0, out: meta.duration, speed: 1, volume: c.volume, muted: c.muted, texts: [], peaks: null,
    transform: { scale: 100, x: 0, y: 0, rot: 0 }, kf: { scale: [], x: [], y: [], rot: [] },
    color: { bright: 100, contrast: 100, sat: 100, temp: 0, vig: 0 },
  };
  S.clips.splice(idx, 1, nc);
  S.selectedId = nc.id;
  analyzeAudio(file).then((pk) => { if (pk) { nc.peaks = pk; renderTimeline(); } });
  busyEnd();
  renderAll();
  await seekToProject(projectStart(idx));
  toast('اتعمل العكس');
}

async function freezeFrame() {
  if (S.exporting) return;
  const i = clipIndexAt(S.playhead);
  const c = S.clips[i];
  if (!c) { toast('حط المؤشر على إطار الأول'); return; }
  const local = clamp(S.playhead - projectStart(i), 0, Math.max(0, clipDur(c) - 0.02));
  const { W, H } = evenSize(c.w || S.res.w, c.h || S.res.h, 1080);
  const still = document.createElement('canvas');
  still.width = W; still.height = H;
  drawFrame(still.getContext('2d', { alpha: false }), els.video, c, local, W, H, { noText: true });
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { alpha: false });
  const dur = 2, fps = 30;
  const totalFrames = Math.round(dur * fps);
  busyStart('بجمّد الإطار…');
  const blob = await recordCanvas(canvas, fps, null, async () => {
    const t0 = performance.now();
    for (let k = 0; k <= totalFrames; k++) {
      if (S.cancelExport) break;
      ctx.drawImage(still, 0, 0);
      busySet(k / totalFrames);
      const wait = t0 + (k / fps) * 1000 - performance.now();
      if (wait > 0) await sleep(wait);
    }
  });
  if (S.cancelExport || !blob || !blob.size) { busyEnd(); toast('اتلغى التجميد'); return; }
  const file = new File([blob], 'freeze-' + (c.name || 'clip'), { type: blob.type });
  const url = URL.createObjectURL(file);
  const meta = await probe(url);
  if (!meta) { busyEnd(); toast('مش قادر أجمّد الإطار'); return; }
  pushUndo();
  const nc = {
    id: uid(), name: 'إطار مجمّد', url, file,
    duration: meta.duration, w: meta.w, h: meta.h, thumb: meta.thumb,
    in: 0, out: meta.duration, speed: 1, volume: 0, muted: true, texts: [], peaks: null,
    transform: { scale: 100, x: 0, y: 0, rot: 0 }, kf: { scale: [], x: [], y: [], rot: [] },
    color: { bright: 100, contrast: 100, sat: 100, temp: 0, vig: 0 },
  };
  S.clips.splice(i + 1, 0, nc);
  S.selectedId = nc.id;
  busyEnd();
  renderAll();
  await seekToProject(projectStart(i + 1));
  toast('اتضاف إطار مجمّد ٢ ثانية');
}

/* --- speed --- */
function openSpeed() {
  const c = requireClip();
  if (!c) return;
  $$('#speedChips button').forEach((b) => b.classList.toggle('on', parseFloat(b.dataset.s) === c.speed));
  openSheet('#sheetSpeed');
}
function setSpeed(v) {
  const c = requireClip();
  if (!c) return;
  pushUndo();
  const keepStart = projectStart(S.clips.indexOf(c));
  c.speed = v;
  c.texts = c.texts.map((t) => ({ ...t, start: Math.min(t.start, clipDur(c)), end: Math.min(t.end, clipDur(c)) }));
  $$('#speedChips button').forEach((b) => b.classList.toggle('on', parseFloat(b.dataset.s) === v));
  renderAll();
  seekToProject(keepStart);
  toast('السرعة ' + v + 'x');
}

/* --- volume --- */
function openVol() {
  const c = requireClip();
  if (!c) return;
  $('#volRange').value = Math.round(c.volume * 100);
  $('#volLbl').textContent = Math.round(c.volume * 100) + '%';
  $('#muteBtn').textContent = c.muted ? 'إلغاء الكتم' : 'كتم الصوت';
  openSheet('#sheetVol');
}
function setVol(v) {
  const c = selectedClip();
  if (!c) return;
  c.volume = v / 100;
  if (c.volume > 0) c.muted = false;
  applyGain(c);
  $('#volLbl').textContent = Math.round(v) + '%';
  renderTimeline();
}

/* ============ export ============ */
function pickMime() {
  const cands = [
    ['video/mp4;codecs="avc1.4d002a,mp4a.40.2"', 'MP4 • H.264 + AAC'],
    ['video/mp4;codecs="avc1.42E01E,mp4a.40.2"', 'MP4 • H.264 + AAC'],
    ['video/mp4;codecs=avc1.4d002a', 'MP4 • H.264'],
    ['video/mp4;codecs=avc1.42E01E', 'MP4 • H.264'],
    ['video/mp4', 'MP4'],
    ['video/webm;codecs="vp9,opus"', 'WebM • VP9'],
    ['video/webm;codecs="vp8,opus"', 'WebM • VP8'],
    ['video/webm', 'WebM'],
  ];
  for (const [m, label] of cands) {
    try {
      if (window.MediaRecorder && MediaRecorder.isTypeSupported(m)) return { mime: m, label };
    } catch (e) {}
  }
  return { mime: '', label: 'فيديو' };
}

function extFor(mime) {
  return mime.indexOf('mp4') >= 0 ? 'mp4' : 'webm';
}

function exportSize() {
  const ar = (S.res.w || 9) / (S.res.h || 16);
  const long = S.exportOpts.long || 720;
  let w, h;
  if (ar >= 1) { w = long; h = Math.round(long / ar); }
  else { h = long; w = Math.round(long * ar); }
  w -= w % 2; h -= h % 2;
  return { w: Math.max(2, w), h: Math.max(2, h) };
}

/* ============ تصدير بإطارات ثابتة (WebCodecs) ============ */
const wcAudioCache = new Map();
let wcModule = null;

function wcReady() {
  return typeof window.VideoEncoder === 'function' && typeof window.VideoFrame === 'function';
}

async function wcMuxerModule() {
  if (!wcModule) wcModule = await import('./mp4-muxer.mjs');
  return wcModule;
}

async function wcDecodeAudio(clip) {
  const key = clipSrcKey(clip);
  if (wcAudioCache.has(key)) return wcAudioCache.get(key);
  const job = (async () => {
    try {
      if (!clip.file || !clip.file.arrayBuffer) return null;
      const buf = await clip.file.arrayBuffer();
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      const tmp = new AC({ sampleRate: 48000 });
      const ab = await new Promise((res, rej) => {
        let settled = false;
        const ok = (b) => { if (!settled) { settled = true; res(b); } };
        const bad = (e) => { if (!settled) { settled = true; rej(e); } };
        try {
          const p = tmp.decodeAudioData(buf, ok, bad);
          if (p && p.then) p.then(ok).catch(bad);
        } catch (e) { bad(e); }
      });
      try { tmp.close(); } catch (e) {}
      return ab;
    } catch (e) { return null; }
  })();
  wcAudioCache.set(key, job);
  return job;
}

async function wcMixAudio(total) {
  const sr = 48000;
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OAC) return null;
  const frames = Math.max(1024, Math.ceil(total * sr));
  const oc = new OAC(2, frames, sr);
  let used = 0;
  for (let i = 0; i < S.clips.length; i++) {
    const c = S.clips[i];
    if (c.muted || !(c.volume > 0)) continue;
    const ab = await wcDecodeAudio(c);
    if (!ab) continue;
    const w = audioWindow(c);
    const a0 = Math.max(w[0], c.in, 0);
    const a1 = Math.min(w[1], c.out, ab.duration);
    if (!(a1 - a0 > 0.03)) continue;
    const when = projectStart(i) + (a0 - c.in) / c.speed;
    const g = oc.createGain();
    g.gain.value = Math.min(1, c.volume);
    g.connect(oc.destination);
    const s = oc.createBufferSource();
    s.buffer = ab;
    s.playbackRate.value = c.speed;
    s.connect(g);
    try { s.start(Math.max(0, when), a0, a1 - a0); used++; } catch (e) {}
  }
  if (!used) return null;
  return await oc.startRendering();
}

async function wcPickVideo(W, H, fps, bitrate) {
  const avc = ['avc1.640034', 'avc1.640033', 'avc1.4d0033', 'avc1.4d002a', 'avc1.4d0028', 'avc1.42002a', 'avc1.42001f'];
  for (const codec of avc) {
    try {
      const s = await VideoEncoder.isConfigSupported({ codec, width: W, height: H, bitrate, framerate: fps });
      if (s && s.supported) return { codec, mux: 'avc', label: 'H.264' };
    } catch (e) {}
  }
  for (const codec of ['vp09.00.10.08', 'vp09.00.31.08']) {
    try {
      const s = await VideoEncoder.isConfigSupported({ codec, width: W, height: H, bitrate, framerate: fps });
      if (s && s.supported) return { codec, mux: 'vp9', label: 'VP9' };
    } catch (e) {}
  }
  return null;
}

async function wcPickAudio() {
  if (typeof window.AudioEncoder !== 'function') return null;
  const cands = [{ codec: 'mp4a.40.2', mux: 'aac' }, { codec: 'opus', mux: 'opus' }];
  for (const c of cands) {
    try {
      const s = await AudioEncoder.isConfigSupported({ codec: c.codec, sampleRate: 48000, numberOfChannels: 2, bitrate: 128000 });
      if (s && s.supported) return c;
    } catch (e) {}
  }
  return null;
}

async function wcSeekFrame(t) {
  const v = els.video;
  if (!isFinite(t)) return;
  if (Math.abs(v.currentTime - t) < 0.0006) return;
  const p = once(v, 'seeked', 8000);
  try { v.currentTime = t; } catch (e) { return; }
  await p;
  if (v.requestVideoFrameCallback) {
    await new Promise((res) => {
      let done = false;
      const fin = () => { if (done) return; done = true; res(); };
      try { v.requestVideoFrameCallback(fin); } catch (e) { fin(); }
      setTimeout(fin, 150);
    });
  }
}

async function wcCaptureClip(ctx, canvas, W, H, fps, enc, ci, clip, startIdx, endIdx, state, getErr) {
  const v = els.video;
  await loadClip(ci);
  v.playbackRate = clip.speed;
  await wcSeekFrame(clip.in);
  const off = projectStart(ci);
  const len = clipDur(clip);
  let pending = null;
  let useRvfc = typeof v.requestVideoFrameCallback === 'function';
  const arm = () => {
    if (!useRvfc) return;
    try {
      v.requestVideoFrameCallback((now, meta) => {
        pending = (meta && typeof meta.mediaTime === 'number') ? meta.mediaTime : v.currentTime;
        arm();
      });
    } catch (e) { useRvfc = false; }
  };
  arm();
  try { await v.play(); } catch (e) {}
  await new Promise((resolve) => {
    let stopped = false;
    const done = () => { if (stopped) return; stopped = true; try { v.pause(); } catch (e) {} resolve(); };
    const emit = (local) => {
      const projT = off + local;
      const idx = Math.min(endIdx - 1, Math.round(projT * fps));
      drawFrame(ctx, v, clip, local, W, H);
      if (S.overlays.length) { syncOverlayVideos(projT, true); drawOverlays(ctx, projT, W, H); }
      while (state.next <= idx && state.next < endIdx) {
        const vf = new VideoFrame(canvas, { timestamp: Math.round(state.next * 1e6 / fps), duration: Math.round(1e6 / fps) });
        enc.encode(vf, { keyFrame: state.next % Math.max(1, fps * 2) === 0 });
        vf.close();
        state.next++;
      }
    };
    let firstDrawn = true;
    emit(0);
    const tick = () => {
      if (stopped) return;
      if (S.cancelExport || getErr()) { done(); return; }
      let local = null;
      if (useRvfc) {
        if (pending != null) { local = Math.max(0, Math.min(len, (pending - clip.in) / clip.speed)); pending = null; }
      } else {
        local = Math.max(0, Math.min(len, (v.currentTime - clip.in) / clip.speed));
      }
      if (local != null || !firstDrawn) {
        const l = local == null ? 0 : local;
        emit(l);
        firstDrawn = true;
      }
      if (enc.encodeQueueSize > 14 && !v.paused) { try { v.pause(); } catch (e) {} }
      else if (v.paused && enc.encodeQueueSize < 5 && !v.ended) { try { v.play(); } catch (e) {} }
      const at = local == null ? (v.currentTime - clip.in) / clip.speed : local;
      if (v.ended || v.currentTime >= clip.out - 0.012 || at >= len - 0.004) { done(); return; }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    setTimeout(() => { if (!stopped) done(); }, Math.ceil(len * 1000 / Math.max(0.25, clip.speed)) + 30000);
  });
  return true;
}

async function exportWithWebCodecs() {
  const size = exportSize();
  const W = size.w, H = size.h;
  const fps = S.exportOpts.fps || 30;
  const total = totalDuration();
  const N = Math.max(1, Math.round(total * fps));
  const bitrate = Math.round(clamp(Math.max(S.exportOpts.bitrate || 4000000, W * H * fps * 0.08), 2000000, 24000000));
  const vcfg = await wcPickVideo(W, H, fps, bitrate);
  if (!vcfg) { const e = new Error('no-video-codec'); e.wc = true; throw e; }
  const mod = await wcMuxerModule();
  const acfg = await wcPickAudio();
  const mix = acfg ? await wcMixAudio(total) : null;

  S.exporting = true;
  S.cancelExport = false;
  els.exportBtn.disabled = true;
  stopPlay();
  ensureAudio();
  if (monitorGain) monitorGain.gain.value = 0;
  let wakeLock = null;
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch (e) {}

  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { alpha: false });
  try { await loadFonts(); } catch (e) {}

  const target = new mod.ArrayBufferTarget();
  const muxOpts = { target, video: { codec: vcfg.mux, width: W, height: H, frameRate: fps }, fastStart: 'in-memory' };
  if (mix && acfg) muxOpts.audio = { codec: acfg.mux, numberOfChannels: 2, sampleRate: 48000 };
  const muxer = new mod.Muxer(muxOpts);

  let vErr = null;
  const enc = new VideoEncoder({
    output: (chunk, meta) => { try { muxer.addVideoChunk(chunk, meta); } catch (e) { vErr = vErr || e; } },
    error: (e) => { vErr = vErr || e; },
  });
  enc.configure({ codec: vcfg.codec, width: W, height: H, bitrate, framerate: fps, latencyMode: 'quality' });

  const titleEl = $('#expTitle');
  if (titleEl) titleEl.textContent = 'جاري التصدير…';
  openSheet('#exportModal');
  $('#expFill').style.width = '0%';
  $('#expPct').textContent = '0%';

  try {
    if (mix && acfg) {
      const aenc = new AudioEncoder({
        output: (chunk, meta) => { try { muxer.addAudioChunk(chunk, meta); } catch (e) {} },
        error: () => {},
      });
      aenc.configure({ codec: acfg.codec, sampleRate: 48000, numberOfChannels: 2, bitrate: 128000 });
      const sr = 48000, CH = 2, CHUNK = 1024;
      const L = mix.getChannelData(0);
      const R = mix.numberOfChannels > 1 ? mix.getChannelData(1) : L;
      for (let off = 0; off < mix.length; off += CHUNK) {
        const n = Math.min(CHUNK, mix.length - off);
        const data = new Float32Array(n * CH);
        data.set(L.subarray(off, off + n), 0);
        data.set(R.subarray(off, off + n), n);
        const ad = new AudioData({ format: 'f32-planar', sampleRate: sr, numberOfFrames: n, numberOfChannels: CH, timestamp: Math.round(off / sr * 1e6), data });
        aenc.encode(ad);
        ad.close();
        if (aenc.encodeQueueSize > 60) await new Promise((r) => setTimeout(r, 0));
      }
      await aenc.flush();
      try { aenc.close(); } catch (e) {}
    }

    // تسجيل بالتتابع: الفيديو بيشتغل طبيعي والمحرك بياخد كل فريم على شبكة زمنية ثابتة
    const state = { next: 0 };
    for (let ci = 0; ci < S.clips.length; ci++) {
      if (S.cancelExport) throw new Error('cancelled');
      const clip = S.clips[ci];
      const off = projectStart(ci);
      const len = clipDur(clip);
      const startIdx = Math.round(off * fps);
      const endIdx = Math.min(N, Math.round((off + len) * fps));
      while (state.next < startIdx) state.next++;
      await wcCaptureClip(ctx, canvas, W, H, fps, enc, ci, clip, startIdx, endIdx, state, () => vErr);
      if (vErr) throw vErr;
      while (state.next < endIdx) {
        const vf = new VideoFrame(canvas, { timestamp: Math.round(state.next * 1e6 / fps), duration: Math.round(1e6 / fps) });
        enc.encode(vf, { keyFrame: state.next % Math.max(1, fps * 2) === 0 });
        vf.close();
        state.next++;
      }
      const pct = clamp((state.next / N) * 100, 0, 100);
      $('#expFill').style.width = pct + '%';
      $('#expPct').textContent = Math.round(pct) + '%';
    }
    await enc.flush();
    try { enc.close(); } catch (e) {}
    if (vErr) throw vErr;
    muxer.finalize();
    const blob = new Blob([target.buffer], { type: 'video/mp4' });
    if (!blob.size) throw new Error('empty-file');
    const name = 'V-' + Date.now() + '.mp4';
    const url = URL.createObjectURL(blob);
    window.__V.lastExport = { size: blob.size, type: 'video/mp4', duration: total, name, mode: 'webcodecs', fps: fps, w: W, h: H };
    window.__V.lastExportBlob = blob;
    $('#expFill').style.width = '100%';
    $('#expPct').textContent = '100%';
    closeSheets();
    const dl = $('#resDownload');
    dl.href = url;
    dl.download = name;
    $('#resInfo').innerHTML = 'المدة ' + fmt(total) + ' • ' + (blob.size / 1048576).toFixed(1) + ' ميجا' + '<br>' + W + '×' + H + ' • MP4 • ' + vcfg.label + ' • ' + fps + ' إطار/ث';
    openSheet('#resultModal');
    S.lastBlob = blob;
    S.lastName = name;
  } finally {
    try { enc.close(); } catch (e) {}
    try { if (wakeLock) await wakeLock.release(); } catch (e) {}
    try { els.video.pause(); } catch (e) {}
    S.exporting = false;
    els.exportBtn.disabled = !S.clips.length;
    if (monitorGain) monitorGain.gain.value = 1;
  }
}

async function exportVideo() {
  if (!S.clips.length) { toast('ضيف فيديو الأول'); return; }
  if (S.exporting) return;
  if (wcReady()) {
    try { await exportWithWebCodecs(); return; }
    catch (e) {
      console.warn('WebCodecs export failed:', e);
      if (S.cancelExport) { closeSheets(); S.cancelExport = false; toast('اتلغى التصدير'); return; }
      toast('التصدير السريع مش متاح هنا — بصدّر بالطريقة العادية');
    }
  }
  return exportWithRecorder();
}

async function exportWithRecorder() {
  if (!S.clips.length) { toast('ضيف فيديو الأول'); return; }
  if (S.exporting) return;
  stopPlay();
  S.exporting = true;
  S.cancelExport = false;
  els.exportBtn.disabled = true;
  let wakeLock = null;
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch (e) {}
  ensureAudio();
  if (audioCtx && audioCtx.state === 'suspended') { try { await audioCtx.resume(); } catch (e) {} }
  if (monitorGain) monitorGain.gain.value = 0;

  const { w: W, h: H } = exportSize();
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { alpha: false });

  try { await loadFonts(); } catch (e) {}
  const pick = pickMime();
  const mime = pick.mime;
  const total = totalDuration();
  let rec = null, chunks = [], stopResolve = null;
  let blob = null;

  try {
    const stream = canvas.captureStream(S.exportOpts.fps || 30);
    const hasAudio = S.clips.some((c) => !c.muted && c.volume > 0);
    if (hasAudio && streamDest) streamDest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
    const opts = { videoBitsPerSecond: S.exportOpts.bitrate || 4000000 };
    if (hasAudio) opts.audioBitsPerSecond = 128000;
    if (mime) opts.mimeType = mime;
    rec = new MediaRecorder(stream, opts);
    const recMime = rec.mimeType || mime || 'video/webm';
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    const stopped = new Promise((res) => { stopResolve = res; });
    rec.onstop = () => stopResolve();
    rec.start(200);

    const expTitleEl = $('#expTitle');
    if (expTitleEl) expTitleEl.textContent = 'جاري التصدير…';
    openSheet('#exportModal');
    $('#expFill').style.width = '0%';
    $('#expPct').textContent = '0%';

    let doneTime = 0;
    let ci = 0;
    {
      const first = S.clips[0];
      await loadClip(0);
      els.video.muted = false;
      els.video.playbackRate = first.speed;
      applyGain(first);
      await seekVideo(first.in);
      try { await els.video.play(); } catch (e) {}
    }
    // حلقة واحدة متصلة لكل المشروع: مفيش وقفة عند حدود المقاطع
    await new Promise((resolve) => {
      const step = () => {
        if (S.cancelExport) { resolve(); return; }
        const clip = S.clips[ci];
        if (!clip) { resolve(); return; }
        const clipLen = clipDur(clip);
        const tClip = Math.max(0, (els.video.currentTime - clip.in) / clip.speed);
        gateAudio(clip, tClip);
        drawFrame(ctx, els.video, clip, tClip, W, H);
        const tProj = doneTime + Math.min(tClip, clipLen);
        if (S.overlays.length) { syncOverlayVideos(tProj, true); drawOverlays(ctx, tProj, W, H); }
        const pct = clamp((tProj / total) * 100, 0, 100);
        $('#expFill').style.width = pct + '%';
        $('#expPct').textContent = Math.round(pct) + '%';

        if (tClip >= clipLen - 0.015 || els.video.ended) {
          const next = ci + 1;
          if (next >= S.clips.length) { resolve(); return; }
          const nc = S.clips[next];
          doneTime += clipLen;
          if (canFlow(clip, nc)) {
            ci = next;
            els.video.dataset.clipId = nc.id;
            els.video.playbackRate = nc.speed;
            applyGain(nc);
          } else {
            ci = next;
            els.video.pause();
            loadClip(next).then(() => {
              els.video.playbackRate = nc.speed;
              applyGain(nc);
              return seekVideo(nc.in);
            }).then(() => els.video.play()).catch(() => {});
          }
          requestAnimationFrame(step);
          return;
        }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });

    // لقطة أخيرة عشان آخر فريم ما يضيعش
    drawFrame(ctx, els.video, S.clips[S.clips.length - 1], clipDur(S.clips[S.clips.length - 1]), W, H);
    await new Promise((r) => setTimeout(r, 180));
    if (rec.state !== 'inactive') rec.stop();
    await stopped;

    if (S.cancelExport) {
      closeSheets();
      toast('اتلغى التصدير');
    } else {
      blob = new Blob(chunks, { type: recMime });
      const ext = extFor(recMime);
      const name = 'V-' + Date.now() + '.' + ext;
      const url = URL.createObjectURL(blob);
      window.__V.lastExport = { size: blob.size, type: recMime, duration: total, name };
      window.__V.lastExportBlob = blob;
      $('#expFill').style.width = '100%';
      $('#expPct').textContent = '100%';
      closeSheets();
      const dl = $('#resDownload');
      dl.href = url;
      dl.download = name;
      $('#resInfo').textContent = 'المدة ' + fmt(total) + ' • الحجم ' + (blob.size / 1048576).toFixed(1) + ' ميجا • ' + pick.label;
      openSheet('#resultModal');
      S.lastBlob = blob;
      S.lastName = name;
    }
  } catch (err) {
    console.error(err);
    closeSheets();
    toast('التصدير وقع: ' + (err && err.message ? err.message : 'خطأ'));
  } finally {
    try { if (wakeLock) await wakeLock.release(); } catch (e) {}
    try { els.video.pause(); } catch (e) {}
    S.exporting = false;
    els.exportBtn.disabled = !S.clips.length;
    if (monitorGain) monitorGain.gain.value = 1;
    seekToProject(0);
  }
}

/* ============ wire up ============ */
async function init() {
  const ovInputEl = $('#ovInput');
  if (ovInputEl) ovInputEl.addEventListener('change', async (e) => {
    await importOverlays(e.target.files);
    e.target.value = '';
  });
  els.fileInput.addEventListener('change', async (e) => {
    await importFiles(e.target.files);
    e.target.value = '';
  });
  $('#pickBtn').addEventListener('click', () => els.fileInput.click());
  const addBtn = $('#addClipBtn');
  if (addBtn) addBtn.addEventListener('click', () => els.fileInput.click());

  els.playBtn.addEventListener('click', () => {
    if (S.playing) { stopPlay(); return; }
    const total = totalDuration();
    if (S.playhead >= total - 0.05) S.playhead = 0;
    playFrom(S.playhead);
  });

  els.exportBtn.addEventListener('click', exportVideo);
  els.undoBtn.addEventListener('click', doUndo);

  // التايم لاين: سحب المؤشر + دوسة للنقل الفوري
  let drag = null;
  let lpTimer = 0;
  let pick = null;

  function dropLine() {
    let el = $('#dropLine');
    if (!el) {
      el = document.createElement('div');
      el.className = 'drop-line';
      el.id = 'dropLine';
      els.tlInner.appendChild(el);
    }
    return el;
  }

  function startPickup(id, card) {
    const idx = S.clips.findIndex((c) => c.id === id);
    if (idx < 0) return;
    drag = null;
    S.scrubbing = false;
    const starts = clipStarts();
    pick = { id, idx, card, x0: 0, moved: false, to: idx, starts, startX: 0 };
    card.classList.add('picked');
    dropLine().style.display = 'block';
    dropLine().style.left = (starts[idx] * PPS) + 'px';
    if (navigator.vibrate) { try { navigator.vibrate(12); } catch (e) {} }
    toast('اسحب المقطع لمكانه');
  }

  function pickupMove(e) {
    if (!pick) return;
    const dx = e.clientX - pick.startX;
    if (!pick.moved && Math.abs(dx) > 5) pick.moved = true;
    if (!pick.moved) return;
    pick.card.style.transform = 'translateX(' + dx + 'px)';
    const cardCenter = pick.starts[pick.idx] * PPS + (clipDur(S.clips[pick.idx]) * PPS) / 2 + dx;
    let to = 0;
    for (let i = 0; i < S.clips.length; i++) {
      if (i === pick.idx) continue;
      const c0 = pick.starts[i] * PPS + (clipDur(S.clips[i]) * PPS) / 2;
      if (cardCenter > c0) to++;
    }
    pick.to = clamp(to, 0, S.clips.length - 1);
    const lineX = (pick.to <= pick.idx ? pick.starts[pick.to] : pick.starts[pick.to] + clipDur(S.clips[pick.to])) * PPS;
    dropLine().style.left = lineX + 'px';
  }

  function pickupEnd() {
    if (!pick) return;
    const p = pick;
    pick = null;
    p.card.classList.remove('picked');
    p.card.style.transform = '';
    const dl = $('#dropLine');
    if (dl) dl.style.display = 'none';
    if (!p.moved) {
      S.multi = [p.id];
      paintMulti();
      toast('اختار مقاطع تانية للدمج');
      return;
    }
    if (p.to !== p.idx) {
      pushUndo();
      const [c0] = S.clips.splice(p.idx, 1);
      S.clips.splice(p.to, 0, c0);
      S.selectedId = c0.id;
      renderAll();
      seekToProject(projectStart(p.to));
      toast('اتغيّر الترتيب');
    }
  }

  function onScrubMove(e) {
    if (pick) { pickupMove(e); return; }
    if (!drag) return;
    const dx = e.clientX - drag.x0;
    if (!drag.moved && Math.abs(dx) > 4) { drag.moved = true; clearTimeout(lpTimer); }
    if (!drag.moved) return;
    if (drag.ph) {
      const t = timeAtX(e.clientX);
      S.playhead = t;
      updateTimeUI();
      const now = performance.now();
      if (now - scrubT > 70) { scrubT = now; scrubTo(t); }
      return;
    }
    // سحب الشريط = تحريك المحتوى مع الإصبع (سحب لليمين = وقت أقدم)
    els.tl.scrollLeft = drag.sl0 - dx;
    placePlayhead();
  }
  function onScrubEnd(e) {
    clearTimeout(lpTimer);
    if (pick) {
      pickupEnd();
      document.removeEventListener('pointermove', onScrubMove);
      document.removeEventListener('pointerup', onScrubEnd);
      document.removeEventListener('pointercancel', onScrubEnd);
      return;
    }
    document.removeEventListener('pointermove', onScrubMove);
    document.removeEventListener('pointerup', onScrubEnd);
    document.removeEventListener('pointercancel', onScrubEnd);
    if (!drag) return;
    const moved = drag.moved;
    const wasPh = drag.ph;
    drag = null;
    S.scrubbing = false;
    if (moved && !wasPh) { placePlayhead(); return; }
    const t = (e && typeof e.clientX === 'number' && isFinite(e.clientX)) ? timeAtX(e.clientX) : S.playhead;
    seekToProject(clamp(t, 0, Math.max(0, totalDuration())));
    renderTimeline();
  }
  els.tl.addEventListener('pointerdown', (e) => {
    if (S.exporting) return;
    if (e.target.closest('.th')) return;
    const tlt = e.target.closest('.tlt');
    if (tlt && tlt.dataset.id) return;
    const card = e.target.closest('.tlc, .tla');
    if (card && card.dataset.id) {
      if (S.multi.length) { toggleMulti(card.dataset.id); return; }
      selectClip(card.dataset.id);
      if (card.classList.contains('tlc')) {
        const id = card.dataset.id;
        clearTimeout(lpTimer);
        const downX = e.clientX;
        lpTimer = setTimeout(() => {
          if (!drag || drag.moved) return;
          startPickup(id, card);
          if (pick) pick.startX = downX;
        }, 480);
      }
    }
    drag = { x0: e.clientX, sl0: els.tl.scrollLeft, moved: false };
    if (pick) pick.startX = e.clientX;
    S.scrubbing = true;
    try { els.tl.setPointerCapture(e.pointerId); } catch (err) {}
    document.addEventListener('pointermove', onScrubMove);
    document.addEventListener('pointerup', onScrubEnd);
    document.addEventListener('pointercancel', onScrubEnd);
  });
  els.tl.addEventListener('scroll', () => { placePlayhead(); });

  const phHit = $('#phHit');
  if (phHit) {
    phHit.addEventListener('pointerdown', (e) => {
      if (S.exporting) return;
      e.stopPropagation();
      e.preventDefault();
      drag = { x0: e.clientX, sl0: els.tl.scrollLeft, moved: true, ph: true };
      S.scrubbing = true;
      document.addEventListener('pointermove', onScrubMove);
      document.addEventListener('pointerup', onScrubEnd);
      document.addEventListener('pointercancel', onScrubEnd);
    });
  }

  els.tl.addEventListener('wheel', (e) => {
    if (e.ctrlKey) {
      e.preventDefault();
      PPS = clamp(PPS * (e.deltaY > 0 ? 0.9 : 1.1), PPS_MIN, PPS_MAX);
      renderTimeline();
      followPlayhead(true);
    }
  }, { passive: false });

  // مقابض القص على أطراف المقاطع (غير مدمّرة)
  let trimDrag = null;
  els.tl.addEventListener('pointerdown', (e) => {
    const h = e.target.closest('.th');
    if (!h) return;
    e.stopPropagation();
    e.preventDefault();
    const c0 = S.clips.find((x) => x.id === h.dataset.id);
    if (!c0) return;
    const aw = audioWindow(c0);
    trimDrag = {
      id: c0.id, kind: h.dataset.trim,
      x0: e.clientX, in0: c0.in, out0: c0.out, aIn0: aw[0], aOut0: aw[1],
      moved: false,
    };
    S.selectedId = c0.id;
    document.addEventListener('pointermove', trimMove);
    document.addEventListener('pointerup', trimEnd);
    document.addEventListener('pointercancel', trimEnd);
  });
  function trimMove(e) {
    if (!trimDrag) return;
    const dx = e.clientX - trimDrag.x0;
    if (!trimDrag.moved && Math.abs(dx) < 3) return;
    if (!trimDrag.moved) { trimDrag.moved = true; pushUndo(); }
    const dt = dx / PPS;
    const c0 = S.clips.find((x) => x.id === trimDrag.id);
    if (!c0) return;
    const dur = c0.duration || 0;
    if (trimDrag.kind === 'in') {
      c0.in = clamp(trimDrag.in0 + dt, 0, c0.out - 0.25);
      if (typeof c0.audioIn === 'number') c0.audioIn = clamp(c0.audioIn, c0.in, c0.out);
    } else if (trimDrag.kind === 'out') {
      c0.out = clamp(trimDrag.out0 + dt, c0.in + 0.25, dur);
      if (typeof c0.audioOut === 'number') c0.audioOut = clamp(c0.audioOut, c0.in, c0.out);
    } else if (trimDrag.kind === 'audioIn') {
      c0.audioIn = clamp(trimDrag.aIn0 + dt, c0.in, audioWindow(c0)[1] - 0.1);
    } else if (trimDrag.kind === 'audioOut') {
      c0.audioOut = clamp(trimDrag.aOut0 + dt, audioWindow(c0)[0] + 0.1, c0.out);
    }
    renderTimeline();
    const idx = S.clips.indexOf(c0);
    S.playhead = projectStart(idx) + (trimDrag.kind === 'in' || trimDrag.kind === 'audioIn' ? 0.02 : Math.max(0.02, clipDur(c0) - 0.05));
    updateTimeUI();
    if (trimDrag.kind === 'audioIn' || trimDrag.kind === 'audioOut') drawWaves();
    else scrubTo(S.playhead);
  }
  function trimEnd() {
    document.removeEventListener('pointermove', trimMove);
    document.removeEventListener('pointerup', trimEnd);
    document.removeEventListener('pointercancel', trimEnd);
    if (!trimDrag) return;
    const moved = trimDrag.moved;
    trimDrag = null;
    if (moved) {
      scheduleSave();
      renderAll();
      seekToProject(S.playhead);
      toast('اتظبط القص');
    }
  }

  // مسار الطبقات: اختيار + سحب لتغيير وقت الظهور
  let oDrag = null;
  const laneOverEl = els.laneOver;
  if (laneOverEl) {
    laneOverEl.addEventListener('pointerdown', (e) => {
      const el = e.target.closest('.tlo');
      if (!el) return;
      e.stopPropagation();
      e.preventDefault();
      const o = S.overlays.find((x) => x.id === el.dataset.id);
      if (!o) return;
      selectOverlay(o.id);
      oDrag = { o, x0: e.clientX, at0: o.at, el, moved: false };
      document.addEventListener('pointermove', oMove);
      document.addEventListener('pointerup', oEnd);
      document.addEventListener('pointercancel', oEnd);
    });
    function oMove(e) {
      if (!oDrag) return;
      const dx = (e.clientX - oDrag.x0) / PPS;
      if (!oDrag.moved && Math.abs(e.clientX - oDrag.x0) < 4) return;
      if (!oDrag.moved) { oDrag.moved = true; pushUndo(); }
      oDrag.o.at = clamp(oDrag.at0 + dx, 0, Math.max(0, totalDuration() - 0.2));
      oDrag.el.style.left = (oDrag.o.at * PPS).toFixed(1) + 'px';
      S.playhead = clamp(oDrag.o.at + 0.05, 0, totalDuration());
      updateTimeUI();
      drawPreview();
    }
    function oEnd() {
      document.removeEventListener('pointermove', oMove);
      document.removeEventListener('pointerup', oEnd);
      document.removeEventListener('pointercancel', oEnd);
      if (!oDrag) return;
      const moved = oDrag.moved;
      oDrag = null;
      if (moved) { scheduleSave(); seekToProject(S.playhead); toast('اتغيّر وقت الطبقة'); }
    }
  }

  // مسار النص: سحب المقطع نفسه أو أطرافه
  let tDrag = null;
  const laneTextEl = els.laneText;
  if (laneTextEl) {
    laneTextEl.addEventListener('pointerdown', (e) => {
      const el = e.target.closest('.tlt');
      if (!el) return;
      e.stopPropagation();
      e.preventDefault();
      const cl = S.clips.find((x) => x.id === el.dataset.clip);
      const tx = cl && cl.texts.find((t) => t.id === el.dataset.tx);
      if (!tx) return;
      S.selectedId = cl.id;
      S.textSel = tx.id;
      selectClip(cl.id);
      renderTextLane();
      const idx = S.clips.indexOf(cl);
      const wasSel = S.textSel === tx.id;
      if (wasSel) { openTextEdit(tx); return; }
      const lt = tx.start;
      seekToProject(projectStart(idx) + lt + 0.02);
      const mode = e.target.classList.contains('l') ? 'l' : e.target.classList.contains('r') ? 'r' : 'move';
      tDrag = { mode, x0: e.clientX, s0: tx.start, e0: tx.end, tx, cl, el, moved: false };
      document.addEventListener('pointermove', tMove);
      document.addEventListener('pointerup', tEnd);
      document.addEventListener('pointercancel', tEnd);
    });
    function tMove(e) {
      if (!tDrag) return;
      const dx = (e.clientX - tDrag.x0) / PPS;
      if (!tDrag.moved && Math.abs(e.clientX - tDrag.x0) < 4) return;
      if (!tDrag.moved) { tDrag.moved = true; pushUndo(); }
      const d = clipDur(tDrag.cl);
      const tx = tDrag.tx;
      if (tDrag.mode === 'move') {
        const len = Math.max(0.2, tDrag.e0 - tDrag.s0);
        const s = clamp(tDrag.s0 + dx, 0, Math.max(0, d - len));
        tx.start = s; tx.end = s + len;
      } else if (tDrag.mode === 'l') {
        tx.start = clamp(tDrag.s0 + dx, 0, tx.end - 0.2);
      } else {
        tx.end = clamp(tDrag.e0 + dx, tx.start + 0.2, d);
      }
      layoutTextLane();
      drawPreview();
      const idx2 = S.clips.indexOf(tDrag.cl);
      S.playhead = projectStart(idx2) + tx.start;
      updateTimeUI();
    }
    function tEnd() {
      document.removeEventListener('pointermove', tMove);
      document.removeEventListener('pointerup', tEnd);
      document.removeEventListener('pointercancel', tEnd);
      if (!tDrag) return;
      const moved = tDrag.moved;
      tDrag = null;
      if (moved) { scheduleSave(); renderTextLane(); toast('اتظبط وقت النص'); }
    }
  }

  // سحب/تحجيم/تدوير النص على المعاينة (لمس حقيقي)
  const pointers = new Map();
  let g = null;
  let firstTarget = 'clip';
  function canvasPt(e) {
    const r = els.preview.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width * S.res.w, y: (e.clientY - r.top) / r.height * S.res.h };
  }
  function selCtx() {
    const i = clipIndexAt(S.playhead);
    const cl = S.clips[i];
    if (!cl) return null;
    const lt = clamp(S.playhead - projectStart(i), 0, clipDur(cl));
    const t = S.textSel ? cl.texts.find((x) => x.id === S.textSel) : null;
    return { cl, lt, t };
  }
  function handleHit(pt, tx) {
    const b = textBox(pctx, tx, S.res.w, S.res.h);
    const r = handleRadius(S.res.w);
    const hs = [
      ['nw', b.x - 6, b.y - 6], ['ne', b.x + b.w + 6, b.y - 6],
      ['sw', b.x - 6, b.y + b.h + 6], ['se', b.x + b.w + 6, b.y + b.h + 6],
      ['rot', b.cx, b.y - 6 - r * 2.2],
    ];
    for (const h of hs) if (Math.hypot(pt.x - h[1], pt.y - h[2]) < r * 2.0) return h[0];
    return null;
  }
  function applyClipProp(k, v) {
    const c = S.clips[clipIndexAt(S.playhead)];
    if (!c) return;
    if (!c.transform) c.transform = { scale: 100, x: 0, y: 0, rot: 0 };
    c.transform[k] = v;
    const t = clamp(S.playhead - projectStart(S.clips.indexOf(c)), 0, clipDur(c));
    const arr = (c.kf && c.kf[k]) || [];
    if (arr.length) {
      const hit = arr.findIndex((x) => Math.abs(x.t - t) < 0.06);
      if (hit >= 0) arr[hit].v = v;
      else arr.push({ t, v });
      arr.sort((a2, b2) => a2.t - b2.t);
    }
  }
  function clipTr() {
    const c = S.clips[clipIndexAt(S.playhead)];
    if (!c) return null;
    if (!c.transform) c.transform = { scale: 100, x: 0, y: 0, rot: 0 };
    return { c, tr: c.transform };
  }

  els.preview.addEventListener('pointerdown', (e) => {
    const cur = selCtx();
    if (!cur || !cur.cl) return;
    const pt = canvasPt(e);
    pointers.set(e.pointerId, pt);
    try { els.preview.setPointerCapture(e.pointerId); } catch (err) {}
    document.addEventListener('pointermove', pMove);
    document.addEventListener('pointerup', pEnd);
    document.addEventListener('pointercancel', pEnd);

    if (pointers.size === 2) {
      const ps = Array.from(pointers.values());
      const d0 = Math.max(1, Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y));
      const a0 = Math.atan2(ps[1].y - ps[0].y, ps[1].x - ps[0].x);
      if (cur.t && firstTarget === 'text') {
        g = { mode: 'pinch', t: cur.t, d0, a0, size0: cur.t.size, rot0: cur.t.rot || 0 };
      } else {
        const ct = clipTr();
        if (!ct) return;
        g = { mode: 'clip-pinch', d0, a0, scale0: ct.tr.scale || 100, rot0: ct.tr.rot || 0 };
      }
      return;
    }
    if (pointers.size > 2) return;

    firstTarget = 'clip';
    if (cur.t) {
      const h = handleHit(pt, cur.t);
      if (h) {
        firstTarget = 'text';
        const b = textBox(pctx, cur.t, S.res.w, S.res.h);
        g = { mode: h === 'rot' ? 'rotate' : 'scale', t: cur.t, cx: b.cx, cy: b.cy,
          d0: Math.max(1, Math.hypot(pt.x - b.cx, pt.y - b.cy)), a0: Math.atan2(pt.y - b.cy, pt.x - b.cx),
          size0: cur.t.size, rot0: cur.t.rot || 0 };
        e.preventDefault();
        return;
      }
    }
    const hit = hitText(cur.cl, cur.lt, pt.x, pt.y);
    if (hit) {
      firstTarget = 'text';
      const wasSel = S.textSel === hit.id;
      S.textSel = hit.id;
      g = { mode: 'move', t: hit, p0: pt, fx: textX(hit), fy: hit.y, wasSel, moved: false, t0: Date.now() };
      e.preventDefault();
      renderTextLane();
      drawPreview();
      return;
    }
    // لمسة على الفيديو نفسه: تحريك/تحجيم/تدوير المقطع
    const ct = clipTr();
    if (!ct) return;
    S.textSel = null;
    g = { mode: 'clip-move', p0: pt, x0: ct.tr.x || 0, y0: ct.tr.y || 0, moved: false };
    e.preventDefault();
    renderTextLane();
    drawPreview();
  });

  function pMove(e) {
    if (!g) return;
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, canvasPt(e));
    const t = g.t;
    if (g.mode === 'pinch') {
      const ps = Array.from(pointers.values());
      if (ps.length < 2) return;
      const d = Math.max(1, Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y));
      const a = Math.atan2(ps[1].y - ps[0].y, ps[1].x - ps[0].x);
      t.size = clamp(g.size0 * (d / g.d0), 2, 60);
      t.rot = clamp(g.rot0 + (a - g.a0) * 180 / Math.PI, -180, 180);
      drawPreview();
      return;
    }
    const pt = canvasPt(e);
    if (g.mode === 'clip-pinch') {
      const ps = Array.from(pointers.values());
      if (ps.length < 2) return;
      const d = Math.max(1, Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y));
      const a2 = Math.atan2(ps[1].y - ps[0].y, ps[1].x - ps[0].x);
      applyClipProp('scale', clamp(g.scale0 * (d / g.d0), 20, 400));
      applyClipProp('rot', clamp(g.rot0 + (a2 - g.a0) * 180 / Math.PI, -180, 180));
      drawPreview();
      return;
    }
    if (g.mode === 'clip-move') {
      const dx = (pt.x - g.p0.x) / S.res.w * 100, dy = (pt.y - g.p0.y) / S.res.h * 100;
      if (Math.abs(dx) > 0.6 || Math.abs(dy) > 0.6) g.moved = true;
      applyClipProp('x', clamp(g.x0 + dx, -100, 100));
      applyClipProp('y', clamp(g.y0 + dy, -100, 100));
      drawPreview();
      return;
    }
    if (g.mode === 'move') {
      const dx = (pt.x - g.p0.x) / S.res.w, dy = (pt.y - g.p0.y) / S.res.h;
      if (Math.abs(pt.x - g.p0.x) > S.res.w * 0.01 || Math.abs(pt.y - g.p0.y) > S.res.h * 0.01) g.moved = true;
      const bx = textBox(pctx, t, S.res.w, S.res.h);
      const hx = bx.w / 2 / S.res.w, hy = bx.h / 2 / S.res.h;
      t.x = clamp(g.fx + dx, Math.min(0.5, hx), Math.max(0.5, 1 - hx));
      t.y = clamp(g.fy + dy, Math.min(0.5, hy), Math.max(0.5, 1 - hy));
      drawPreview();
    } else if (g.mode === 'scale') {
      const d = Math.max(1, Math.hypot(pt.x - g.cx, pt.y - g.cy));
      t.size = clamp(g.size0 * (d / g.d0), 2, 60);
      drawPreview();
    } else if (g.mode === 'rotate') {
      const a = Math.atan2(pt.y - g.cy, pt.x - g.cx);
      t.rot = clamp(g.rot0 + (a - g.a0) * 180 / Math.PI, -180, 180);
      drawPreview();
    }
  }

  function pEnd(e) {
    if (e && e.pointerId !== undefined) pointers.delete(e.pointerId);
    if (pointers.size >= 1 && g && g.mode !== 'pinch') {
      // سيبنا إصبع والتاني لسه على الشاشة
    }
    if (pointers.size === 0) {
      document.removeEventListener('pointermove', pMove);
      document.removeEventListener('pointerup', pEnd);
      document.removeEventListener('pointercancel', pEnd);
      if (!g) return;
      const mode = g.mode;
      const tapSel = g.wasSel && !g.moved && (Date.now() - g.t0) < 500;
      const tapText = g.t;
      g = null;
      scheduleSave();
      renderTextLane();
      if (tapSel) { openTextEdit(tapText); return; }
      if (mode === 'clip-move' || mode === 'clip-pinch') { toast('اتظبط الفيديو'); paintPanelSafe(); return; }
      if (mode === 'move') toast('اتظبط مكان النص');
      else if (mode === 'scale') toast('اتغيّر حجم النص');
      else if (mode === 'rotate') toast('اتغيّر دوران النص');
      else toast('اتظبط النص');
    } else if (g && g.mode === 'pinch' && pointers.size < 2) {
      g = null;
      scheduleSave();
      drawPreview();
    }
  }

  // لوحة المقطع: حجم/موضع/دوران + keyframes
  const KF_KEYS = ['scale', 'x', 'y', 'rot'];
  function clipLocalTime() {
    const i = clipIndexAt(S.playhead);
    if (i < 0) return 0;
    return clamp(S.playhead - projectStart(i), 0, clipDur(S.clips[i]));
  }
  function paintPanelSafe() {
    try { paintPanel(); } catch (e) {}
  }

  function paintPanel() {
    const c = selTarget();
    if (!c) return;
    const t = clipLocalTime();
    const isOv = !!c.transform && !c.kf;
    const tr = c.transform || {};
    const vals = isOv
      ? { scale: tr.scale || 100, x: tr.x || 0, y: tr.y || 0, rot: tr.rot || 0 }
      : {
        scale: propAt(c, 'scale', t, 100), x: propAt(c, 'x', t, 0),
        y: propAt(c, 'y', t, 0), rot: propAt(c, 'rot', t, 0),
      };
    $('#rngScale').value = Math.round(vals.scale);
    $('#rngX').value = Math.round(vals.x);
    $('#rngY').value = Math.round(vals.y);
    $('#rngRot').value = Math.round(vals.rot);
    $('#valScale').textContent = Math.round(vals.scale) + '%';
    $('#valX').textContent = Math.round(vals.x);
    $('#valY').textContent = Math.round(vals.y);
    $('#valRot').textContent = Math.round(vals.rot) + '\u00b0';
    const col = c.color || { bright: 100, contrast: 100, sat: 100, temp: 0, vig: 0 };
    $('#rngBright').value = Math.round(col.bright);
    $('#rngContrast').value = Math.round(col.contrast);
    $('#rngSat').value = Math.round(col.sat);
    $('#rngTemp').value = Math.round(col.temp);
    $('#rngVig').value = Math.round(col.vig);
    $('#valBright').textContent = Math.round(col.bright) + '%';
    $('#valContrast').textContent = Math.round(col.contrast) + '%';
    $('#valSat').textContent = Math.round(col.sat) + '%';
    $('#valTemp').textContent = Math.round(col.temp);
    $('#valVig').textContent = Math.round(col.vig);
    const list = [];
    KF_KEYS.forEach((k) => {
      const arr = (c.kf && c.kf[k]) || [];
      arr.forEach((kf, idx) => list.push({ k, idx, t: kf.t, v: kf.v }));
    });
    list.sort((a2, b2) => a2.t - b2.t);
    $('#kfList').innerHTML = list.length
      ? '<div class="kfhead">Keyframes</div>' + list.map((x) =>
          '<button class="kfchip" data-kk="' + x.k + '" data-ki="' + x.idx + '">' +
          '<span>' + ({ scale: 'حجم', x: 'X', y: 'Y', rot: 'دوران' })[x.k] + ' ' + fmt(x.t) + '</span>' +
          '<i>' + Math.round(x.v) + '</i><em>×</em></button>').join('')
      : '<div class="kfhint">مفيش keyframes لسه.</div>';
  }
  function selTarget() {
    if (S.selOverlay) {
      const o = S.overlays.find((x) => x.id === S.selOverlay);
      if (o) return o;
    }
    return selectedClip();
  }
  function setProp(k, v) {
    const ov = S.selOverlay ? S.overlays.find((x) => x.id === S.selOverlay) : null;
    if (ov) {
      if (!ov.transform) ov.transform = { scale: 100, x: 0, y: 0, rot: 0 };
      ov.transform[k] = v;
      scheduleSave(); drawPreview(); paintPanel();
      return;
    }
    const c = selectedClip();
    if (!c) return;
    const t = clipLocalTime();
    const arr = (c.kf && c.kf[k]) || [];
    c.transform[k] = v;
    if (arr.length) {
      const hit = arr.findIndex((x) => Math.abs(x.t - t) < 0.06);
      if (hit >= 0) arr[hit].v = v;
      else arr.push({ t, v });
      arr.sort((a2, b2) => a2.t - b2.t);
      c.kf[k] = arr;
    }
    scheduleSave();
    drawPreview();
    paintPanel();
  }
  function addKf(k) {
    const c = selectedClip();
    if (!c) return;
    const t = clipLocalTime();
    const cur = propAt(c, k, t, k === 'scale' ? 100 : 0);
    const arr = c.kf[k] || (c.kf[k] = []);
    const hit = arr.findIndex((x) => Math.abs(x.t - t) < 0.06);
    if (hit >= 0) arr.splice(hit, 1);
    else arr.push({ t, v: cur });
    arr.sort((a2, b2) => a2.t - b2.t);
    scheduleSave();
    paintPanel();
    toast(hit >= 0 ? 'اتشال الـkeyframe' : 'اتضاف keyframe');
  }
  $$('.kfbtn').forEach((b2) => b2.addEventListener('click', () => addKf(b2.dataset.kf)));
  [['rngScale', 'scale'], ['rngX', 'x'], ['rngY', 'y'], ['rngRot', 'rot']].forEach(([id, k]) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('input', () => setProp(k, parseFloat(el.value)));
  });
  [['rngBright', 'bright'], ['rngContrast', 'contrast'], ['rngSat', 'sat'], ['rngTemp', 'temp'], ['rngVig', 'vig']].forEach(([id, k]) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('input', () => {
      const c = selectedClip();
      if (!c) return;
      if (!c.color) c.color = { bright: 100, contrast: 100, sat: 100, temp: 0, vig: 0 };
      c.color[k] = parseFloat(el.value);
      scheduleSave();
      drawPreview();
      paintPanel();
    });
  });

  const kfList = document.getElementById('kfList');
  if (kfList) kfList.addEventListener('click', (e) => {
    const chip = e.target.closest('.kfchip');
    if (!chip) return;
    const c = selectedClip();
    if (!c) return;
    const k = chip.dataset.kk, idx = +chip.dataset.ki;
    if (e.target.closest('em')) { c.kf[k].splice(idx, 1); scheduleSave(); paintPanel(); return; }
    const t = c.kf[k][idx].t;
    seekToProject(projectStart(S.clips.indexOf(c)) + t);
    paintPanel();
  });
  const flipH = document.getElementById('flipH');
  if (flipH) flipH.addEventListener('click', () => {
    const ov = S.selOverlay ? S.overlays.find((x) => x.id === S.selOverlay) : null;
    const c = ov || selectedClip();
    if (!c) return;
    c.flipH = !c.flipH;
    scheduleSave(); drawPreview();
    toast(c.flipH ? 'اتقلب أفقي' : 'رجع أفقي');
  });
  const flipV = document.getElementById('flipV');
  if (flipV) flipV.addEventListener('click', () => {
    const ov = S.selOverlay ? S.overlays.find((x) => x.id === S.selOverlay) : null;
    const c = ov || selectedClip();
    if (!c) return;
    c.flipV = !c.flipV;
    scheduleSave(); drawPreview();
    toast(c.flipV ? 'اتقلب رأسي' : 'رجع رأسي');
  });

  const resetBtn = document.getElementById('clipReset');
  if (resetBtn) resetBtn.addEventListener('click', () => {
    const c = selectedClip();
    if (!c) return;
    pushUndo();
    c.transform = { scale: 100, x: 0, y: 0, rot: 0 };
    c.kf = { scale: [], x: [], y: [], rot: [] };
    c.color = { bright: 100, contrast: 100, sat: 100, temp: 0, vig: 0 };
    drawPreview(); paintPanel(); scheduleSave();
  });

  // سحب شريط الأدوات أفقياً (بديل مضمون للسكرول باللمس)
  const barEl = document.getElementById('tlbar');
  if (barEl) {
    let bDrag = null, bMoved = false;
    barEl.addEventListener('pointerdown', (e) => {
      bDrag = { x: e.clientX, sl: barEl.scrollLeft };
      bMoved = false;
    });
    document.addEventListener('pointermove', (e) => {
      if (!bDrag) return;
      const dx = e.clientX - bDrag.x;
      if (!bMoved && Math.abs(dx) < 6) return;
      bMoved = true;
      barEl.scrollLeft = bDrag.sl - dx;
    });
    document.addEventListener('pointerup', () => { bDrag = null; setTimeout(() => { bMoved = false; }, 60); });
    document.addEventListener('pointercancel', () => { bDrag = null; bMoved = false; });
    barEl.addEventListener('click', (e) => {
      if (bMoved) { e.stopPropagation(); e.preventDefault(); }
    }, true);
  }

  $$('.tlbtn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const a2 = btn.dataset.tl;
      if (a2 === 'panel') { if (!selTarget()) { toast('اختار مقطع الأول'); return; } paintPanel(); openSheet('#sheetClip'); }
      else if (a2 === 'text') openText();
      else if (a2 === 'split') splitAtPlayhead();
      else if (a2 === 'del') deleteClip();
      else if (a2 === 'dup') duplicateClip();
      else if (a2 === 'trim') openTrim();
      else if (a2 === 'speed') openSpeed();
      else if (a2 === 'vol') openVol();
      else if (a2 === 'merge') mergeSelected();
      else if (a2 === 'layer') { const ov = $('#ovInput'); if (ov) ov.click(); }
      else if (a2 === 'reverse') reverseClip();
      else if (a2 === 'freeze') freezeFrame();
      else if (a2 === 'add') els.fileInput.click();
    });
  });

  $$('.tool').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = btn.dataset.act;
      if (act === 'trim') openTrim();
      else if (act === 'split') splitAtPlayhead();
      else if (act === 'text') openText();
      else if (act === 'speed') openSpeed();
      else if (act === 'vol') openVol();
      else if (act === 'left') moveClipBy(-1);
      else if (act === 'right') moveClipBy(1);
      else if (act === 'dup') duplicateClip();
      else if (act === 'del') deleteClip();
    });
  });

  $$('[data-close]').forEach((b) => b.addEventListener('click', () => closeSheets()));
  $$('.sheet').forEach((s) => s.addEventListener('click', (e) => { if (e.target === s) closeSheets(); }));

  $('#trimIn').addEventListener('input', () => { applyTrimLive(); });
  $('#trimOut').addEventListener('input', () => { applyTrimLive(); });

  $('#textSize').addEventListener('input', () => {
    syncTextLabels();
    const v = parseFloat($('#textSize').value);
    textEdit.size = v;
    styleSelected('size', v);
  });
  $('#textInput').addEventListener('input', () => {
    if (textMode !== 'edit' || !S.textSel) return;
    const t = textTarget && textTarget.texts.find((x) => x.id === S.textSel);
    if (!t) return;
    t.text = $('#textInput').value;
    renderTextLane();
    drawPreview();
    scheduleSave();
  });
  $('#textStart').addEventListener('input', () => {
    syncTextLabels();
    if (textMode !== 'edit' || !S.textSel || !textTarget) return;
    const t = textTarget.texts.find((x) => x.id === S.textSel);
    if (!t) return;
    const v = parseFloat($('#textStart').value);
    t.start = Math.min(v, t.end - 0.2);
    renderTextLane(); drawPreview(); scheduleSave();
  });
  $('#textEnd').addEventListener('input', () => {
    syncTextLabels();
    if (textMode !== 'edit' || !S.textSel || !textTarget) return;
    const t = textTarget.texts.find((x) => x.id === S.textSel);
    if (!t) return;
    const v = parseFloat($('#textEnd').value);
    t.end = Math.max(v, t.start + 0.2);
    renderTextLane(); drawPreview(); scheduleSave();
  });
  $$('#textPos button').forEach((b) => b.addEventListener('click', () => {
    textEdit.y = parseFloat(b.dataset.y);
    $$('#textPos button').forEach((x) => x.classList.toggle('on', x === b));
    styleSelected('y', textEdit.y);
  }));
  $$('#textColor button').forEach((b) => b.addEventListener('click', () => {
    textEdit.color = b.dataset.color;
    $$('#textColor button').forEach((x) => x.classList.toggle('on', x === b));
    styleSelected('color', textEdit.color);
  }));
  const colorPick = $('#textColorPick');
  if (colorPick) colorPick.addEventListener('input', () => {
    textEdit.color = colorPick.value;
    $$('#textColor button').forEach((x) => x.classList.toggle('on', x.dataset.color === colorPick.value));
    styleSelected('color', colorPick.value);
  });
  $$('#textColor button').forEach((b) => b.addEventListener('click', () => {
    const cp = $('#textColorPick');
    if (cp) cp.value = b.dataset.color;
  }));
  $$('#fontList button').forEach((b) => b.addEventListener('click', () => {
    textEdit.font = b.dataset.font;
    $$('#fontList button').forEach((x) => x.classList.toggle('on', x === b));
    if (!styleSelected('font', textEdit.font)) toast('الخط: ' + b.dataset.font);
    else toast('اتغيّر الخط');
  }));
  $('#textApply').addEventListener('click', addText);
  const delBtn2 = $('#textDelete');
  if (delBtn2) delBtn2.addEventListener('click', () => {
    if (!textTarget || !S.textSel) return;
    pushUndo();
    textTarget.texts = textTarget.texts.filter((x) => x.id !== S.textSel);
    S.textSel = null;
    closeSheets();
    renderAll();
    toast('اتحذف النص');
  });

  $$('#speedChips button').forEach((b) => b.addEventListener('click', () => setSpeed(parseFloat(b.dataset.s))));

  $('#volRange').addEventListener('input', (e) => setVol(parseFloat(e.target.value)));
  $('#muteBtn').addEventListener('click', () => {
    const c = selectedClip();
    if (!c) return;
    c.muted = !c.muted;
    applyGain(c);
    $('#muteBtn').textContent = c.muted ? 'إلغاء الكتم' : 'كتم الصوت';
    renderTimeline();
  });

  $('#expCancel').addEventListener('click', () => { S.cancelExport = true; });

  const expBtn2 = document.getElementById('expSettingsBtn');
  if (expBtn2) expBtn2.addEventListener('click', () => {
    $$('#expRes button').forEach((b2) => b2.classList.toggle('on', +b2.dataset.res === S.exportOpts.long));
    $$('#expFps button').forEach((b2) => b2.classList.toggle('on', +b2.dataset.fps === S.exportOpts.fps));
    $$('#expRate button').forEach((b2) => b2.classList.toggle('on', +b2.dataset.rate === S.exportOpts.bitrate));
    openSheet('#sheetExport');
  });
  $$('#expRes button').forEach((b2) => b2.addEventListener('click', () => {
    S.exportOpts.long = +b2.dataset.res;
    $$('#expRes button').forEach((x) => x.classList.toggle('on', x === b2));
    scheduleSave();
  }));
  $$('#expFps button').forEach((b2) => b2.addEventListener('click', () => {
    S.exportOpts.fps = +b2.dataset.fps;
    $$('#expFps button').forEach((x) => x.classList.toggle('on', x === b2));
    scheduleSave();
  }));
  $$('#expRate button').forEach((b2) => b2.addEventListener('click', () => {
    S.exportOpts.bitrate = +b2.dataset.rate;
    $$('#expRate button').forEach((x) => x.classList.toggle('on', x === b2));
    scheduleSave();
  }));

  $('#newProjBtn').addEventListener('click', newProject);
  $('#backBtn').addEventListener('click', async () => {
    if (S.clips.length) await saveProject();
    showHome();
  });
  $('#projList').addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]');
    if (act) {
      const id = act.dataset.id;
      if (act.dataset.act === 'dup') duplicateProject(id);
      if (act.dataset.act === 'del') {
        if (confirm('تمسح المشروع ده؟')) deleteProject(id);
      }
      return;
    }
    const card = e.target.closest('.pcard');
    if (card) openProject(card.dataset.id);
  });

  $('#resShare').addEventListener('click', async () => {
    if (!S.lastBlob) return;
    const file = new File([S.lastBlob], S.lastName, { type: S.lastBlob.type });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'V' }); } catch (e) {}
    } else {
      toast('المشاركة مش متاحة هنا، نزّل الفيديو');
    }
  });

  // install prompt
  let deferred = null;
  const bar = $('#installBar');
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e;
    bar.classList.add('show');
  });
  $('#installBtn').addEventListener('click', async () => {
    if (!deferred) { toast('التثبيت من قائمة المتصفح: إضافة للشاشة الرئيسية'); return; }
    deferred.prompt();
    await deferred.userChoice;
    deferred = null;
    bar.classList.remove('show');
  });
  $('#installClose').addEventListener('click', () => bar.classList.remove('show'));

  // keyboard (desktop testing)
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT') return;
    if (e.code === 'Space') { e.preventDefault(); els.playBtn.click(); }
    if (e.key === 's') splitAtPlayhead();
  });

  // service worker
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').then((reg) => {
        try { reg.update(); } catch (e) {}
      }).catch(() => {});
    });
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloaded) return;
      reloaded = true;
      try {
        if (sessionStorage.getItem('v-sw-reloaded') === '1') return;
        sessionStorage.setItem('v-sw-reloaded', '1');
      } catch (e) {}
      // نحفظ أي تغيير قبل إعادة التحميل عشان ما يضيعش
      const doReload = () => setTimeout(() => { window.location.reload(); }, 150);
      try {
        if (S.clips.length) Promise.resolve(saveProject()).then(doReload, doReload);
        else doReload();
      } catch (e) { doReload(); }
    });
    setTimeout(() => { try { sessionStorage.removeItem('v-sw-reloaded'); } catch (e) {} }, 6000);
  }

  const hadProject = await restoreProject();
  renderAll();
  if (hadProject) {
    showEditor();
    fitPreview(); // بعد ما المسرح يظهر — عشان المعاينة تاخد مقاسها
    if (S.clips.length) setTimeout(() => { seekToProject(0).catch(() => {}); }, 260);
  } else showHome();
  let rzT = null;
  window.addEventListener('resize', () => { clearTimeout(rzT); rzT = setTimeout(() => { renderTimeline(); fitPreview(); }, 120); });
  window.__V = {
    state: S, importFiles, exportVideo, splitAtPlayhead, seekToProject,
    totalDuration, lastExport: null, lastExportBlob: null, drawPreview, addText, setSpeed,
    saveProject, restoreProject, clearProject, openProject, newProject, showHome, renderHome, propAt,
    renderTimeline, renderTextLane, textBox, hitText, selectText,
    reverseClip, freezeFrame,
    drawTextHandles,
    placePlayhead, timeAtX, scrubTo,
    importOverlays, selectOverlay, deleteOverlay, drawOverlays, syncOverlayVideos, renderOverLane,
    mergeSelected, toggleMulti, clearMulti, paintMulti,
    openTextEdit,
  };
}

init();
