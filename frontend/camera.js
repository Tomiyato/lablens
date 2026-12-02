// In-app camera for the Home upload card (desktop webcams and phones):
// live preview with a document frame, Capture / Retake / Use photo, several pages.
// Captured pages are handed back as JPEG File objects and go through the same
// upload path as picked files. Every camera track is stopped when the dialog closes.
import { t } from './i18n.js';
import { html, icon, esc } from './dom.js';

const MAX_EDGE = 2600;   // same cap the upload path uses for big photos
const JPEG_QUALITY = 0.92;

let cam = null; // the open session, see openCamera()

/** Why the in-app camera can't run here (null when it can). Checked synchronously, inside the click. */
export function cameraBlocker() {
  if (!window.isSecureContext) return 'insecure';
  if (!navigator.mediaDevices?.getUserMedia) return 'unsupported';
  return null;
}

/**
 * Open the camera dialog.
 * max: how many pages may still be added; onDone(files): called with the accepted pages;
 * onPickFiles() / onPhoneApp(): fall back to the file picker / the phone's camera app.
 */
export function openCamera({ max, onDone, onPickFiles, onPhoneApp }) {
  if (cam) return;
  const dlg = document.createElement('dialog');
  dlg.className = 'dialog camera-dialog';
  dlg.setAttribute('aria-labelledby', 'cam-title');
  document.body.appendChild(dlg);
  cam = { dlg, max, onDone, onPickFiles, onPhoneApp, stream: null, shots: [], pending: null, phase: 'starting', error: null, note: '', closed: false };

  dlg.innerHTML = String(html`
    <div class="cam">
      <header class="cam-head">
        <h2 id="cam-title">${icon('camera', { size: 20 })}${t('camera.title')}</h2>
        <button type="button" class="icon-btn cam-close" data-cam="close" aria-label="${t('common.close')}">${icon('x', { size: 20 })}</button>
      </header>
      <div class="cam-stage">
        <video class="cam-video" playsinline muted autoplay aria-label="${t('camera.preview')}"></video>
        <img class="cam-still" alt="" hidden>
        <div class="cam-frame" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
        <p class="cam-hint">${t('camera.hint')}</p>
        <div class="cam-msg" hidden></div>
      </div>
      <p class="cam-status" role="status" aria-live="polite"></p>
      <ul class="cam-shots" hidden></ul>
      <div class="cam-actions btn-row"></div>
    </div>`);

  dlg.addEventListener('click', onClick);
  dlg.addEventListener('close', cleanup, { once: true });
  window.addEventListener('hashchange', closeCamera);
  window.addEventListener('pagehide', closeCamera);
  dlg.showModal();
  draw();
  start();
}

export function closeCamera() {
  if (cam?.dlg.open) cam.dlg.close();
}

function cleanup() {
  const c = cam;
  if (!c) return;
  c.closed = true;
  stopTracks(c.stream);
  const video = c.dlg.querySelector('video');
  if (video) video.srcObject = null;
  [...c.shots, c.pending].forEach((s) => s && URL.revokeObjectURL(s.url));
  window.removeEventListener('hashchange', closeCamera);
  window.removeEventListener('pagehide', closeCamera);
  c.dlg.remove();
  cam = null;
}

const stopTracks = (stream) => stream?.getTracks().forEach((tr) => tr.stop());

function errorKind(e) {
  switch (e?.name) {
    case 'NotAllowedError': case 'SecurityError': case 'PermissionDeniedError': return 'denied';
    case 'NotFoundError': case 'DevicesNotFoundError': case 'OverconstrainedError': return 'none';
    case 'NotReadableError': case 'TrackStartError': case 'AbortError': return 'busy';
    default: return 'generic';
  }
}

async function start() {
  const c = cam;
  c.phase = 'starting';
  c.error = null;
  draw();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      // Rear camera on phones; any camera on laptops. Ask for a sharp frame: small print must stay readable.
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    });
  } catch (e) {
    if (c.closed) return;
    c.phase = 'error';
    c.error = errorKind(e);
    draw();
    c.dlg.querySelector('[data-cam="retry"], [data-cam="pick"]')?.focus();
    return;
  }
  if (c.closed) { stopTracks(stream); return; } // dialog closed while the permission prompt was open
  c.stream = stream;
  // If the camera is unplugged or revoked mid-session, show the error instead of a frozen picture.
  stream.getVideoTracks().forEach((tr) => tr.addEventListener('ended', () => {
    if (c.closed || c.phase === 'error') return;
    c.phase = 'error'; c.error = 'generic'; draw();
  }));
  const video = c.dlg.querySelector('video');
  video.srcObject = stream;
  try { await video.play(); } catch { /* autoplay of a muted stream is allowed; ignore */ }
  c.phase = 'live';
  draw();
  c.dlg.querySelector('[data-cam="capture"]')?.focus();
}

async function capture() {
  const c = cam;
  const video = c.dlg.querySelector('video');
  const w = video.videoWidth; const h = video.videoHeight;
  if (!w || !h) return;
  const scale = Math.min(1, MAX_EDGE / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', JPEG_QUALITY));
  if (!blob || c.closed) return;
  c.pending = { blob, url: URL.createObjectURL(blob) };
  c.phase = 'review';
  c.note = t('camera.review');
  draw();
  c.dlg.querySelector('[data-cam="use"]')?.focus();
}

function finish() {
  const c = cam;
  const files = c.shots.map((s, i) => new File([s.blob], `camera-page-${i + 1}.jpg`, { type: 'image/jpeg', lastModified: Date.now() }));
  const { onDone } = c;
  closeCamera();
  if (files.length) onDone(files);
}

function onClick(ev) {
  const c = cam;
  if (!c) return;
  const el = ev.target.closest('[data-cam]');
  if (!el) return;
  switch (el.dataset.cam) {
    case 'close': closeCamera(); break;
    case 'capture': if (c.shots.length < c.max) capture(); break;
    case 'retake':
      if (c.pending) URL.revokeObjectURL(c.pending.url);
      c.pending = null; c.phase = 'live'; c.note = '';
      draw();
      c.dlg.querySelector('[data-cam="capture"]')?.focus();
      break;
    case 'use':
      if (!c.pending) break;
      c.shots.push(c.pending);
      c.pending = null;
      c.phase = 'live';
      c.note = c.shots.length >= c.max ? t('camera.full', { max: c.max }) : t('camera.added', { n: c.shots.length });
      draw();
      c.dlg.querySelector(c.shots.length >= c.max ? '[data-cam="done"]' : '[data-cam="capture"]')?.focus();
      break;
    case 'remove': {
      const i = Number(el.dataset.index);
      const [s] = c.shots.splice(i, 1);
      if (s) URL.revokeObjectURL(s.url);
      c.note = '';
      draw();
      (c.dlg.querySelector(`[data-cam="remove"][data-index="${Math.min(i, c.shots.length - 1)}"]`) || c.dlg.querySelector('[data-cam="capture"]'))?.focus();
      break;
    }
    case 'done': finish(); break;
    case 'retry': start(); break;
    case 'pick': { const fn = c.onPickFiles; closeCamera(); fn?.(); break; }
    case 'phone': { const fn = c.onPhoneApp; closeCamera(); fn?.(); break; }
    default: break;
  }
}

function draw() {
  const c = cam;
  if (!c) return;
  const d = c.dlg;
  const live = c.phase === 'live';
  const review = c.phase === 'review';
  const video = d.querySelector('video');
  const still = d.querySelector('.cam-still');
  const msg = d.querySelector('.cam-msg');
  video.hidden = !(live || c.phase === 'starting');
  still.hidden = !review;
  if (review) { still.src = c.pending.url; still.alt = t('camera.shot', { n: c.shots.length + 1 }); }
  d.querySelector('.cam-frame').hidden = !live;
  d.querySelector('.cam-hint').hidden = !live;

  msg.hidden = !(c.phase === 'starting' || c.phase === 'error');
  msg.className = `cam-msg ${c.phase === 'error' ? 'cam-msg-error' : ''}`;
  msg.setAttribute('role', c.phase === 'error' ? 'alert' : 'status');
  msg.innerHTML = c.phase === 'starting'
    ? `<span class="spinner" aria-hidden="true"></span><span>${esc(t('camera.starting'))}</span>`
    : c.phase === 'error' ? `${icon('alertCircle', { size: 22 })}<p>${esc(t(`camera.err.${c.error}`))}</p>` : '';

  const full = c.shots.length >= c.max;
  const status = d.querySelector('.cam-status');
  const count = t('camera.count', { n: c.shots.length, max: c.max });
  status.textContent = c.note ? `${c.note} ${c.shots.length ? count : ''}`.trim() : (c.shots.length ? count : '');
  status.hidden = !status.textContent;

  const list = d.querySelector('.cam-shots');
  list.hidden = !c.shots.length;
  list.innerHTML = c.shots.map((s, i) => String(html`
    <li class="cam-shot">
      <img src="${s.url}" alt="${t('camera.shot', { n: i + 1 })}">
      <button type="button" class="cam-shot-rm" data-cam="remove" data-index="${i}" aria-label="${t('camera.removeShot', { n: i + 1 })}">${icon('x', { size: 14 })}</button>
    </li>`)).join('');

  const touch = matchMedia('(pointer: coarse)').matches && typeof c.onPhoneApp === 'function';
  let buttons;
  if (review) {
    buttons = html`
      <button type="button" class="btn btn-secondary" data-cam="retake">${icon('retake', { size: 18 })}${t('camera.retake')}</button>
      <button type="button" class="btn btn-primary" data-cam="use">${icon('check', { size: 18 })}${t('camera.use')}</button>`;
  } else if (c.phase === 'error') {
    buttons = html`
      ${c.error !== 'none' ? html`<button type="button" class="btn btn-secondary" data-cam="retry">${icon('refresh', { size: 18 })}${t('err.retry')}</button>` : ''}
      <button type="button" class="btn btn-primary" data-cam="pick">${icon('file', { size: 18 })}${t('camera.pickFiles')}</button>
      ${touch ? html`<button type="button" class="btn btn-ghost" data-cam="phone">${icon('camera', { size: 18 })}${t('camera.phoneApp')}</button>` : ''}
      ${c.shots.length ? html`<button type="button" class="btn btn-ghost" data-cam="done">${t('camera.done')}</button>` : ''}`;
  } else {
    buttons = html`
      ${touch ? html`<button type="button" class="btn btn-ghost" data-cam="phone">${t('camera.phoneApp')}</button>` : ''}
      <span class="cam-spacer"></span>
      ${c.shots.length ? html`<button type="button" class="btn btn-secondary" data-cam="done">${icon('check', { size: 18 })}${t('camera.done')} (${c.shots.length})</button>` : html`<button type="button" class="btn btn-ghost" data-cam="close">${t('common.cancel')}</button>`}
      <button type="button" class="btn btn-primary btn-lg cam-capture" data-cam="capture" ${live && !full ? '' : 'disabled'}>${icon('camera', { size: 20 })}${t('camera.capture')}</button>`;
  }
  // Keep focus on the same control across redraws when it still exists.
  const focused = d.contains(document.activeElement) ? document.activeElement.dataset?.cam : null;
  d.querySelector('.cam-actions').innerHTML = String(buttons);
  if (focused && !d.contains(document.activeElement)) d.querySelector(`.cam-actions [data-cam="${focused}"]`)?.focus();
}
