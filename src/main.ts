import * as THREE from 'three';
import { Track } from './track';
import { World } from './world';
import { Car } from './car';
import { Cockpit, EYE } from './cockpit';
import { Input } from './input';
import { EngineAudio } from './audio';
import { PRESETS, loadSettings, saveSettings, loadBest, saveBest, type Settings, type QualityKey } from './settings';

const $ = (id: string) => document.getElementById(id)!;
const canvas = $('c') as HTMLCanvasElement;
const isTouch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
if (isTouch) document.body.classList.add('touch');

const settings: Settings = loadSettings();

// ---------- renderer / scene ----------
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !isTouch, powerPreference: 'high-performance' });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false;

const track = new Track();
const world = new World(renderer, track);
const camera = new THREE.PerspectiveCamera(65, 16 / 9, 0.05, 2600);
camera.rotation.order = 'YXZ';

const carRoot = new THREE.Group();
world.scene.add(carRoot);
carRoot.add(camera);

const mirrorRT = new THREE.WebGLRenderTarget(256, 76, { depthBuffer: true });
mirrorRT.texture.colorSpace = THREE.SRGBColorSpace;
const mirrorCam = new THREE.PerspectiveCamera(36, 256 / 76, 0.2, 1500);
mirrorCam.position.set(0, 1.35, 0.5);
mirrorCam.rotation.y = Math.PI;
carRoot.add(mirrorCam);

const cockpit = new Cockpit(mirrorRT.texture);
carRoot.add(cockpit.group);

const car = new Car();
const input = new Input(canvas);
const audio = new EngineAudio();

// ---------- quality ----------
let preset = PRESETS.high;
let resScale = 1;
let mirrorEvery = 1;
let autoMode = false;
let frameCounter = 0;

function applyQuality(key: QualityKey) {
  autoMode = key === 'auto';
  const base = key === 'auto' ? (isTouch ? 'medium' : 'high') : key;
  preset = PRESETS[base];
  resScale = key === 'auto' && isTouch ? 0.85 : 1;
  mirrorEvery = preset.mirrorEvery;
  mirrorRT.setSize(preset.mirrorW, Math.round(preset.mirrorW * 0.296));
  mirrorCam.aspect = preset.mirrorW / Math.round(preset.mirrorW * 0.296); mirrorCam.updateProjectionMatrix();
  world.applyQuality(preset.shadows, preset.shadowSize, preset.trees);
  updatePixelRatio();
}
function updatePixelRatio() {
  renderer.setPixelRatio(Math.min(devicePixelRatio, preset.pixelRatioCap) * resScale);
  renderer.setSize(innerWidth, innerHeight, false);
}
function applyTod() {
  world.applyTimeOfDay(settings.tod);
  cockpit.setLight({ day: 0.38, sunset: 0.3, night: 0.12 }[settings.tod]);
}
function resize() {
  updatePixelRatio();
  camera.aspect = innerWidth / innerHeight;
  const hfov = (98 * Math.PI) / 180;
  camera.fov = THREE.MathUtils.clamp((2 * Math.atan(Math.tan(hfov / 2) / camera.aspect) * 180) / Math.PI, 52, 88);
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
addEventListener('orientationchange', () => setTimeout(resize, 200));

// ---------- game state ----------
type State = 'menu' | 'countdown' | 'run';
let state: State = 'menu';
let needsReset = true;
let countdown = 0;
let lapTime = 0, lapCount = 1, lastLap: number | null = null, bestLap: number | null = loadBest();
let prevS = 0, sectorMask = 1, wrongWay = 0, msgTimer = 0, startedOnce = false;

function fmt(t: number | null) {
  if (t === null) return '--:--.--';
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
}
function resetCar() {
  const p = track.startPose(3);
  car.reset(p.x, p.z, p.heading);
  prevS = track.query(p.x, p.z, false).s;
}
function resetGame() {
  resetCar();
  lapTime = 0; lapCount = 1; lastLap = null; sectorMask = 1; wrongWay = 0;
  needsReset = false;
  if (settings.mode === 'attack') { state = 'countdown'; countdown = 3.99; } else state = 'run';
}
function showMsg(text: string, ms = 1200, warn = false) {
  const el = $('msg'); el.textContent = text; el.className = warn ? 'warn' : ''; msgTimer = ms / 1000;
}

// ---------- menu ----------
function syncSeg() {
  document.querySelectorAll<HTMLElement>('.seg').forEach((seg) => {
    const key = seg.dataset.key as keyof Settings;
    seg.querySelectorAll('button').forEach((b) => b.classList.toggle('sel', b.dataset.v === settings[key]));
  });
}
document.querySelectorAll<HTMLElement>('.seg').forEach((seg) => {
  seg.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b) return;
    const key = seg.dataset.key as 'mode' | 'quality' | 'tod';
    (settings as unknown as Record<string, string>)[key] = b.dataset.v!;
    saveSettings(settings);
    if (key === 'mode') needsReset = true;
    if (key === 'quality') applyQuality(settings.quality);
    if (key === 'tod') applyTod();
    syncSeg();
  });
});
$('help').innerHTML = isTouch
  ? '左: ハンドルを回す ／ 右: アクセル・ブレーキ ／ 画面ドラッグで見回し<br>HAND=サイドブレーキ(ドリフト) ⟲=コースに戻る'
  : 'W/↑ アクセル ・ S/↓ ブレーキ/バック ・ A D/←→ ハンドル ・ Space サイドブレーキ<br>ドラッグで見回し ・ R コースに戻る ・ Esc メニュー';

async function enterPlay() {
  audio.start(); audio.resume();
  document.body.classList.add('playing');
  $('menu').style.display = 'none';
  if (isTouch) {
    try { await document.documentElement.requestFullscreen?.(); } catch { /* ignore */ }
    try { await (screen.orientation as unknown as { lock?: (o: string) => Promise<void> }).lock?.('landscape'); } catch { /* ignore */ }
    try { await (navigator as unknown as { wakeLock?: { request: (t: string) => Promise<unknown> } }).wakeLock?.request('screen'); } catch { /* ignore */ }
  }
  if (!startedOnce || needsReset) { resetGame(); startedOnce = true; }
  else state = lapTime === 0 && settings.mode === 'attack' && countdown > 0 ? 'countdown' : 'run';
  resize();
}
function openMenu() {
  if (state === 'menu') return;
  if (state === 'countdown' || state === 'run') pausedFrom = state;
  state = 'menu';
  audio.suspend();
  $('menu').style.display = 'flex';
  $('restart').style.display = 'block';
  $('start').textContent = '再開';
  document.body.classList.remove('playing');
}
let pausedFrom: State = 'run';
$('start').addEventListener('click', async () => {
  const resume = startedOnce && !needsReset;
  await enterPlay();
  if (resume) state = pausedFrom;
});
$('restart').addEventListener('click', async () => { needsReset = true; await enterPlay(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) openMenu(); });

// ---------- update ----------
const EYE_V = EYE.clone();
let headX = 0, headPitch = 0, shakeT = 0, impact = 0, dist = 0;
const noise = (t: number) => Math.sin(t * 1.7) * 0.5 + Math.sin(t * 3.9 + 1.3) * 0.3 + Math.sin(t * 8.3 + 0.4) * 0.2;

function stepPhysics(dt: number) {
  const q0 = track.query(car.x, car.z);
  const off = Math.abs(q0.offset);
  const surf = off < 6.1 ? { grip: 1, drag: 0 } : { grip: 0.7, drag: 2.0 };
  const frozen = state === 'countdown';
  car.update(dt, frozen ? { throttle: 0, brake: 1, steer: 0, handbrake: 1 } : { throttle: input.throttle, brake: input.brake, steer: input.steer, handbrake: input.handbrake }, surf);
  if (frozen) { car.vx = car.vz = 0; car.x = car.x; }

  // ガードレール
  const q = track.query(car.x, car.z);
  if (Math.abs(q.offset) > track.wallOffset) {
    const sgn = Math.sign(q.offset), rx = -q.tz, rz = q.tx;
    car.x = q.cx + rx * sgn * track.wallOffset;
    car.z = q.cz + rz * sgn * track.wallOffset;
    const hit = car.bounce(-rx * sgn, -rz * sgn);
    impact = Math.max(impact, Math.min(1, hit / 15));
  }
  return q;
}

function updateLap(q: ReturnType<Track['query']>, dt: number) {
  const fwd = car.vx * q.tx + car.vz * q.tz;
  wrongWay = fwd < -3 ? wrongWay + dt : 0;
  if (settings.mode !== 'attack' || state !== 'run') { prevS = q.s; return; }
  lapTime += dt;
  const L = track.length;
  if (fwd > 0) sectorMask |= 1 << Math.min(3, Math.floor((q.s / L) * 4));
  if (prevS > L * 0.75 && q.s < L * 0.25 && sectorMask === 15) {
    lastLap = lapTime;
    const best = bestLap === null || lapTime < bestLap;
    if (best) { bestLap = lapTime; saveBest(lapTime); }
    showMsg(best ? `BEST ${fmt(lapTime)}` : fmt(lapTime), 2500);
    lapTime = 0; lapCount++; sectorMask = 1;
  }
  prevS = q.s;
}

let hudT = 0, clusterT = 0, fpsAcc = 0, fpsN = 0, fpsT = 0, lastFps = 60;
let last = performance.now();

function frame(now: number) {
  const rawDt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const dt = rawDt;
  frameCounter++;

  if (input.pauseRequested) { input.pauseRequested = false; openMenu(); }
  if (input.resetRequested) {
    input.resetRequested = false;
    if (state !== 'menu') {
      const q = track.query(car.x, car.z, false);
      const c = track.pts[q.index], t = track.tan[q.index];
      car.reset(c.x, c.z, Math.atan2(-t.x, -t.z));
      prevS = q.s;
    }
  }

  let q = track.query(car.x, car.z);
  if (state !== 'menu') {
    input.update(dt);
    if (state === 'countdown') {
      const before = Math.ceil(countdown);
      countdown -= dt;
      const after = Math.ceil(countdown);
      if (after !== before && after > 0) showMsg(String(after), 900);
      if (countdown <= 0) { state = 'run'; showMsg('GO!', 900); }
    }
    const steps = Math.max(1, Math.ceil(dt / 0.008));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) q = stepPhysics(h);
    updateLap(q, dt);
    dist += Math.abs(car.speed) * dt;
    audio.update(car.rpm, input.throttle, car.speed, car.slip, Math.abs(q.offset) > 6.1 ? 1 : 0);
  } else {
    input.update(dt * 0); // メニュー中は入力を止める
  }

  // 車の姿勢
  carRoot.position.set(car.x, 0, car.z);
  carRoot.rotation.y = car.heading;

  // 頭の動き + 路面振動
  const offroad = Math.abs(q.offset) > 6.1 ? 1 : 0;
  shakeT += dt * (6 + Math.abs(car.speed) * 0.6);
  const amp = (0.0012 + Math.abs(car.speed) * 0.00003) * (1 + offroad * 7);
  const sx = noise(shakeT) * amp * 0.6, sy = noise(shakeT * 1.31 + 9) * amp;
  impact *= Math.exp(-dt * 6);
  const tx = THREE.MathUtils.clamp(-car.latAcc * 0.0055, -0.07, 0.07);
  const tp = THREE.MathUtils.clamp(car.longAcc * 0.0028, -0.04, 0.03);
  headX += (tx - headX) * Math.min(1, dt * 5);
  headPitch += (tp - headPitch) * Math.min(1, dt * 5);
  camera.position.set(EYE_V.x + headX + sx, EYE_V.y + sy + impact * 0.03 * Math.sin(now * 0.05), EYE_V.z - headPitch * 1.2);
  camera.rotation.set(input.lookPitch + headPitch + sy * 0.6 + impact * 0.04, input.lookYaw + sx * 0.5, -headX * 0.25);
  cockpit.setSteer(car.steerAngle);

  // メーター (30Hz) / 情報ディスプレイ
  clusterT += dt;
  if (clusterT > 1 / 30) {
    clusterT = 0;
    cockpit.drawCluster({ kmh: Math.abs(car.speed) * 3.6, rpm: car.rpm, gear: car.gear });
  }
  hudT += dt;
  if (hudT > 0.1) {
    hudT = 0;
    $('speed').textContent = `${Math.round(Math.abs(car.speed) * 3.6)} km/h`;
    if (settings.mode === 'attack') {
      $('lapinfo').innerHTML = `LAP ${lapCount}<div class="big">${fmt(lapTime)}</div>LAST ${fmt(lastLap)} ／ BEST ${fmt(bestLap)}`;
      cockpit.drawInfo(['TIME ATTACK', `LAP ${lapCount}`, fmt(lapTime), `BEST ${fmt(bestLap)}`]);
    } else {
      $('lapinfo').textContent = '';
      cockpit.drawInfo(['FREE DRIVE', `${Math.round(dist / 100) / 10} km`, `${Math.round(Math.abs(car.speed) * 3.6)} km/h`]);
    }
    if (msgTimer > 0) { /* 表示中 */ }
    if (wrongWay > 1.5 && msgTimer <= 0) showMsg('逆走しています', 300, true);
    $('dbg').textContent = `${Math.round(lastFps)}fps  x${resScale.toFixed(2)}${autoMode ? ' auto' : ''}`;
  }
  if (msgTimer > 0) { msgTimer -= dt; if (msgTimer <= 0) $('msg').textContent = ''; }

  // ヘッドライト
  const fx = -Math.sin(car.heading), fz = -Math.cos(car.heading);
  world.headlight.position.set(car.x + fx * 1.2, 0.8, car.z + fz * 1.2);
  world.headlight.target.position.set(car.x + fx * 30, 0, car.z + fz * 30);
  world.headlight.target.updateMatrixWorld();

  // 描画
  carRoot.updateMatrixWorld(true);
  const camWorld = new THREE.Vector3(); camera.getWorldPosition(camWorld);
  world.update(carRoot.position, camWorld);
  if (preset.shadows) renderer.shadowMap.needsUpdate = true;
  if (frameCounter % mirrorEvery === 0) {
    cockpit.group.visible = false;
    renderer.setRenderTarget(mirrorRT);
    renderer.render(world.scene, mirrorCam);
    renderer.setRenderTarget(null);
    cockpit.group.visible = true;
  }
  renderer.render(world.scene, camera);

  // 自動画質
  fpsAcc += dt; fpsN++; fpsT += dt;
  if (fpsT > 1.5) {
    lastFps = fpsN / fpsAcc;
    if (autoMode && state !== 'menu') {
      if (lastFps < 46 && resScale > 0.5) { resScale = Math.max(0.5, resScale - 0.1); updatePixelRatio(); }
      else if (lastFps < 40 && resScale <= 0.6 && preset.shadows) { preset = { ...preset, shadows: false }; world.applyQuality(false, preset.shadowSize, Math.floor(preset.trees * 0.6)); mirrorEvery = 3; }
      else if (lastFps > 58 && resScale < 1) { resScale = Math.min(1, resScale + 0.05); updatePixelRatio(); }
    }
    fpsAcc = 0; fpsN = 0; fpsT = 0;
  }
}

// ---------- boot ----------
applyQuality(settings.quality);
applyTod();
resize();
resetCar();
syncSeg();
renderer.setAnimationLoop(frame);

// デバッグ/テスト用
(window as unknown as { __game: unknown }).__game = { car, track, settings, get state() { return state; } };
