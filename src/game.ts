import * as THREE from 'three';
import { Track } from './track';
import { World } from './world';
import { Car } from './car';
import { Body3D } from './body3d';
import { Sparks } from './sparks';
import { Damage } from './damage';
import { WheelTravel } from './wheel-travel';
import { CARS, carById } from './cars';
import type { Stage } from './stage/stage';
import { newGround } from './stage/stage';
import { CircuitStage } from './stage/circuit';
import { CircuitScenery } from './stage/circuit-scene';
import { TownStage } from './stage/town/index';
import { TownScene } from './stage/town/scene';
import { Minimap } from './minimap';
import { Cockpit, type CockpitLike } from './cockpit';
import { AventadorCockpit } from './cockpit-avent';
import { LfaCockpit } from './cockpit-lfa';
import { ChallengerCockpit } from './cockpit-challenger';
import { RoadsterCockpit } from './cockpit-roadster';
import { CarBody } from './carbody';
import { GltfBody, loadR33Model } from './carbody-gltf';
import { AventadorBody } from './carbody-avent';
import { LfaBody } from './carbody-lfa';
import { ChallengerBody } from './carbody-challenger';
import { RoadsterBody } from './carbody-roadster';
import { NboxBody } from './carbody-nbox';
import { NboxCockpit } from './cockpit-nbox';
import type { BodyLike } from './body-kit';
import { Input } from './input';
import { EngineAudio } from './audio';
import { QualityManager, type Tier } from './quality';
import { loadSettings, saveSettings, loadBest, saveBest, loadBestDrift, saveBestDrift, ASSIST_VALUE, DRIFT_ASSIST_VALUE, type Settings } from './settings';
import { DriftScore } from './drift';
import { TrafficScene } from './stage/town/traffic-scene';
import { TougeAttack, tougeCourses } from './stage/town/touge';
import { buildTougeGates } from './stage/town/touge-scene';
import { TrainEars } from './train-audio';
import { MAP_INFO, inGate, saveArrival, takeArrival } from './travel';
import type { Gate } from './stage/stage';
import type { Scenery } from './world';

const $ = (id: string) => document.getElementById(id)!;
const canvas = $('c') as HTMLCanvasElement;
const isTouch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
if (isTouch) document.body.classList.add('touch');

const settings: Settings = loadSettings();
// マップ移動の到着 (トンネルの奥から 読み込み直して来た)。行き先のマップを優先する
const arrival = takeArrival();
if (arrival && settings.stage !== arrival.map) { settings.stage = arrival.map; saveSettings(settings); }

// ---------- renderer / scene ----------
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !isTouch, powerPreference: 'high-performance' });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.autoUpdate = false;          // 影は1フレーム1回だけ更新 (ミラー描画で二重に作らない)

// ---------- stage ----------
// 瑞都 (大都会) は 来た時だけ読み込む
const cityMod = settings.stage === 'city' ? await import('./stage/city/index') : null;
const city = cityMod ? cityMod.createCity() : null;
const stage: Stage = city ?? (settings.stage === 'town' ? new TownStage() : new CircuitStage(new Track()));
const track: Track | null = stage instanceof CircuitStage ? stage.track : null;
const world = new World(renderer);
const scenery: Scenery = stage instanceof TownStage ? new TownScene(stage, world.aniso) : new CircuitScenery(track!, world.aniso);
world.setScenery(scenery);
const forestScene = scenery instanceof TownScene ? scenery.forest : null;
if (forestScene && /[?&]trees=off\b/.test(location.search)) forestScene.enabled = false;
const minimap = stage instanceof TownStage ? new Minimap($('minimap') as HTMLCanvasElement, stage) : null;
document.body.classList.toggle('town', stage instanceof TownStage);
document.body.classList.toggle('city', stage.kind === 'city');
/** 到着する出入口 (読み込み直しの前に 通った出入口の 行き先) */
const arriveGate: Gate | null = arrival ? stage.gates?.find((g) => g.id === arrival.gate) ?? null : null;
let arriveAt: { gate: Gate; speed: number } | null = arriveGate ? { gate: arriveGate, speed: Math.max(0, Math.min(90, arrival!.speed)) } : null;
/** 到着で 峠アタックを フリー走行にした時の 元のモード (次の移動で 元へ戻して保存する) */
let startMode: Settings['mode'] | null = null;
if (arriveAt && settings.mode === 'attack') { startMode = 'attack'; settings.mode = 'free'; }
/** タイムアタック: サーキットは周回、潮見は峠アタック */
const mode = () => settings.mode;
const town = stage instanceof TownStage ? stage : null;
// ほかの車 (潮見)
const trafficScene = town ? new TrafficScene() : null;
if (trafficScene && town) { world.scene.add(trafficScene.group); trafficScene.setBusStops(town.busStops); }
// 峠アタック (潮見のタイムアタック)
const courses = town ? tougeCourses(town.net) : [];
let touge: TougeAttack | null = null;
let tougeGates: THREE.Group | null = null;
if (town) document.querySelector<HTMLElement>('.seg[data-key="mode"] button[data-v="attack"]')!.textContent = '峠アタック';
function setupTouge() {
  if (tougeGates) { world.scene.remove(tougeGates); tougeGates = null; }
  touge = null;
  if (!town) return;
  town.traffic.closed.clear();
  if (mode() !== 'attack') return;
  const c = courses.find((q) => q.id === settings.course) ?? courses[0];
  if (!c) return;
  touge = new TougeAttack(c);
  tougeGates = buildTougeGates(c);
  world.scene.add(tougeGates);
  town.traffic.closed.add(c.road);       // コースの道路には車を走らせない
}
function trafficCount() {
  if (!town || !tier) return 0;
  const base = tier.drawDist <= 750 ? 32 : tier.drawDist <= 1100 ? 56 : 84;
  return settings.traffic === 'off' ? 0 : settings.traffic === 'few' ? Math.round(base * 0.5) : base;
}
const gnd = newGround();        // 物理ステップごとの路面
const gndView = newGround();    // 描画用 (車の位置)
const gndCam = newGround();     // 車外カメラの足元
let carY = 0, groundPitch = 0, groundRoll = 0, waterT = 0;
const camera = new THREE.PerspectiveCamera(65, 16 / 9, 0.08, 2600);
camera.rotation.order = 'YXZ';
const BASE_PITCH = -0.06;                        // 自然な視線はやや下向き

// carRoot: 車の位置と向き。chassis: その中でロール・ピッチする車体 (車内・カメラも一緒に傾く)
const carRoot = new THREE.Group();
const chassis = new THREE.Group();
world.scene.add(carRoot);
carRoot.add(chassis);
chassis.add(camera);

const mirrorRT = new THREE.WebGLRenderTarget(256, 75, { depthBuffer: true });
mirrorRT.texture.colorSpace = THREE.SRGBColorSpace;
const mirrorCam = new THREE.PerspectiveCamera();
mirrorCam.matrixAutoUpdate = false;
chassis.add(mirrorCam);

// 車まわり (外装・内装・諸元・物理) は applyCar() で 読み込み直しなしに 差し替えられる
let carSpec = carById(settings.car);
const makeCockpit = (id: string): CockpitLike => id === 'aventador' ? new AventadorCockpit(mirrorRT.texture) : id === 'lfa' ? new LfaCockpit(mirrorRT.texture) : id === 'challenger' ? new ChallengerCockpit(mirrorRT.texture) : id === 'roadster' ? new RoadsterCockpit(mirrorRT.texture) : id === 'nbox' ? new NboxCockpit(mirrorRT.texture) : new Cockpit(mirrorRT.texture);
// R33 の 外装は Blender で 作った glTF (読めなければ 今までの プログラムの 車体)
const r33Model = await loadR33Model();
const makeBody = (id: string): BodyLike => id === 'aventador' ? new AventadorBody() : id === 'lfa' ? new LfaBody() : id === 'challenger' ? new ChallengerBody() : id === 'roadster' ? new RoadsterBody() : id === 'nbox' ? new NboxBody() : r33Model ? new GltfBody(r33Model) : new CarBody();
let cockpit: CockpitLike = makeCockpit(carSpec.id);
chassis.add(cockpit.group);
let body: BodyLike = makeBody(carSpec.id);
const hasCockpit = true;
chassis.add(body.group);
carRoot.add(body.wheels);
// P4: 車輪の 上下 (サスペンションの 縮み)・擦れの 火花
const wheelTravel = new WheelTravel();
const sparks = new Sparks();
world.scene.add(sparks.points);
// P5: へこみ・割れ (車体ごと。乗り換えで 戻した 車は 直して 出す)
const damages = new WeakMap<BodyLike, Damage>();
const damageOf = (b: BodyLike) => { let d = damages.get(b); if (!d) { d = new Damage(b.group, cockpit.group); damages.set(b, d); } return d; };
const dmgP = new THREE.Vector3(), dmgN = new THREE.Vector3();
let lastDent = 0;
let dent: { v: number; x: number; y: number; f: number; nx: number; nf: number; up: boolean } | null = null;

// ---------- 視点 (車内 / 車外追従) ----------
type View = 'cockpit' | 'chase';
let view: View = hasCockpit ? 'cockpit' : 'chase';
let chaseYaw = 0;
function setView(v: View) {
  view = v; input.resetLook();
  if (v === 'chase') { world.scene.add(camera); chaseYaw = car.heading; } else { chassis.add(camera); camera.rotation.set(0, 0, 0); }
  cockpit.head.visible = v === 'chase';
  body.setCockpitView(v === 'cockpit');
  cockpit.setExteriorView?.(v === 'chase' && !!body.hasInterior);
  audio.setView(v === 'cockpit');
  resize();
}

let car = new Car(carSpec);
/** 車体の 上下・ピッチ・ロール (4 輪サスペンション)。高さと 傾きは ここから */
let susp = new Body3D(car);
let flipT = 0;
// ドライブモード: 車に複数あるときだけ 選べる (メニューと M キー)
const modeIdx = () => Math.max(0, car.spec.modes.findIndex((m) => m.id === settings.driveMode));
car.driveMode = modeIdx();
function buildDriveRow() {
  const modes = car.spec.modes;
  settings.driveMode = modes[modeIdx()].id;
  $('driveRow').style.display = modes.length > 1 ? '' : 'none';
  document.querySelector<HTMLElement>('.seg[data-key="driveMode"]')!.innerHTML = modes.map((m) => `<button data-v="${m.id}">${m.name}</button>`).join('');
}
const toastEl = document.createElement('div');
toastEl.style.cssText = 'position:fixed;left:50%;top:18%;transform:translateX(-50%);padding:6px 16px;border-radius:8px;background:rgba(10,12,16,.72);color:#fff;font:600 15px sans-serif;letter-spacing:.06em;pointer-events:none;opacity:0;transition:opacity .3s;z-index:30';
document.body.appendChild(toastEl);
let toastT = 0;
function toast(msg: string) { toastEl.textContent = msg; toastEl.style.opacity = '1'; clearTimeout(toastT); toastT = window.setTimeout(() => (toastEl.style.opacity = '0'), 1400); }
function cycleDriveMode() {
  const modes = car.spec.modes;
  if (modes.length < 2) return;
  settings.driveMode = modes[(modeIdx() + 1) % modes.length].id; saveSettings(settings);
  car.driveMode = modeIdx(); toast(`ドライブモード: ${modes[car.driveMode].name}`); syncSeg();
}
const input = new Input(canvas);
const audio = new EngineAudio(car.spec.sound, car.spec.REDLINE);

// ---------- quality ----------
let tier: Tier;
let frameCounter = 0;
const quality = new QualityManager((t) => {
  tier = t;
  sizeMirror();
  world.applyQuality(t);
  updatePixelRatio();
  if (town) { town.traffic.maxAgents = trafficCount(); town.trains.freq = settings.trains; }
  if (trafficScene) trafficScene.parkDist = t.drawDist <= 750 ? 150 : t.drawDist <= 1100 ? 210 : 260;
}, isTouch);

/** ルームミラーの描画先の大きさ (画質の幅 × 車ごとの鏡の縦横比) */
function sizeMirror() {
  if (!tier) return;
  mirrorRT.setSize(tier.mirrorW, Math.round(tier.mirrorW * (cockpit.mirrorH / cockpit.mirrorW)));
}
function updatePixelRatio() {
  if (!tier) return;
  renderer.setPixelRatio(Math.min(devicePixelRatio, tier.pixelRatio));
  renderer.setSize(innerWidth, innerHeight, false);
}
/** 目 (リトラクタブルヘッドライト) のボタン: その車にあるときだけ出す。夜は 開いた状態で始める */
function syncEyes(openForNight = false) {
  const el = document.getElementById('eyes');
  if (el) { el.style.display = body.popup ? '' : 'none'; el.classList.toggle('on', !!body.popup?.open); }
  if (openForNight && body.popup && settings.tod === 'night' && !body.popup.open) { body.popup.set(true, true); syncEyes(); }
}
function applyTod() {
  world.applyTimeOfDay(settings.tod);
  cockpit.setLight({ day: 0.22, sunset: 0.15, night: 0.06 }[settings.tod]);
  cockpit.setEnvMap(world.envMap);
  body.setEnvMap(world.envMap);
  trafficScene?.setNight(settings.tod === 'night');
  trafficScene?.setEnvMap(world.envMap);
  syncEyes(true);
}
function resize() {
  updatePixelRatio();
  camera.aspect = innerWidth / innerHeight;
  const hfov = ((view === 'chase' ? carSpec.VIEW.chaseFov : carSpec.VIEW.cockpitFov) * Math.PI) / 180;
  camera.fov = THREE.MathUtils.clamp((2 * Math.atan(Math.tan(hfov / 2) / camera.aspect) * 180) / Math.PI, 52, 88);
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
addEventListener('orientationchange', () => setTimeout(resize, 200));

// ---------- mirror ----------
/**
 * ルームミラー: 運転者の目を鏡面で反転した位置に仮想カメラを置き、
 * 鏡の四隅を通る非対称視錐台で描く → 頭の位置・鏡の角度どおりの映り方になる。
 * 実際の平面鏡はかなり狭いので、遊びやすさのため少し広角にしている (WIDEN)。
 */
const WIDEN = 1.35;
const mEye = new THREE.Vector3(), mTmp = new THREE.Vector3(), mMat = new THREE.Matrix4(), mInv = new THREE.Matrix4();
const mCorners = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([x, y]) => new THREE.Vector3(x, y, 0));
const frustum = new THREE.Frustum(), projView = new THREE.Matrix4();

function updateMirrorCamera() {
  const M = cockpit.mirrorCenter, n = cockpit.mirrorNormal;
  // 目 (カメラの車ローカル位置) を鏡面で反転
  const e = camera.position;
  mEye.copy(e).addScaledVector(n, -2 * mTmp.subVectors(e, M).dot(n));
  // 仮想目から鏡の中心を見る姿勢
  mMat.lookAt(mEye, M, cockpit.mirrorUp);
  mMat.setPosition(mEye);
  mirrorCam.matrix.copy(mMat);
  mirrorCam.matrixWorldNeedsUpdate = true;
  mInv.copy(mMat).invert();
  // 鏡の四隅をカメラ空間へ。近平面 = 鏡のいちばん手前の角 (鏡より手前=車内側は映さない)
  const pts = mCorners.map((c) => new THREE.Vector3().copy(M)
    .addScaledVector(cockpit.mirrorRight, (c.x * cockpit.mirrorW) / 2)
    .addScaledVector(cockpit.mirrorUp, (c.y * cockpit.mirrorH) / 2)
    .applyMatrix4(mInv));
  const near = Math.max(0.05, Math.min(...pts.map((p) => -p.z)) * 0.98);
  let l = Infinity, r = -Infinity, b = Infinity, t = -Infinity;
  for (const p of pts) {
    const k = near / -p.z;
    l = Math.min(l, p.x * k); r = Math.max(r, p.x * k); b = Math.min(b, p.y * k); t = Math.max(t, p.y * k);
  }
  const cx = (l + r) / 2, cy = (b + t) / 2, hw = ((r - l) / 2) * WIDEN, hh = ((t - b) / 2) * WIDEN;
  // 遠くは 画質の描画距離の半分まで (小さな鏡に 遠景は ほとんど映らない。C8: 低画質の負担を減らす)
  const far = tier ? Math.min(900, Math.max(300, tier.drawDist * 0.5)) : 900;
  mirrorCam.projectionMatrix.makePerspective(cx - hw, cx + hw, cy + hh, cy - hh, near, far);
  mirrorCam.projectionMatrixInverse.copy(mirrorCam.projectionMatrix).invert();
}

function mirrorVisible() {
  projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  frustum.setFromProjectionMatrix(projView);
  return frustum.intersectsObject(cockpit.mirror);
}

// ---------- game state ----------
type State = 'menu' | 'countdown' | 'run';
let state: State = 'menu';
let pausedFrom: State = 'run';
let needsReset = true;
let startedOnce = false;
let countdown = 0;
const drift = new DriftScore();
let bestDrift = loadBestDrift();
let driftCrash = false;
let lapTime = 0, lapCount = 1, lastLap: number | null = null, bestLap: number | null = loadBest();
let prevS = 0, sectorMask = 1, wrongWay = 0, msgTimer = 0;

function fmt(t: number | null) {
  if (t === null) return '--:--.--';
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
}
function resetCar() {
  if (arriveAt) {        // マップ移動の到着: 出入口から 同じ速さで走り出す
    const { gate, speed } = arriveAt; arriveAt = null;
    stage.setLevel?.(gate.arrive.y);
    car.reset(gate.arrive.x, gate.arrive.z, gate.arrive.heading);
    car.launch(speed);
    snapGround();
    return;
  }
  damageOf(body).reset();
  if (touge) stage.setLevel?.(null);
  const p = touge ? touge.startPose() : stage.start();
  car.reset(p.x, p.z, p.heading);
  if (track) prevS = track.query(p.x, p.z, false).s;
  snapGround();
}
/** 車を置き直したときに 高さ・傾きを即座に合わせる */
function snapGround() {
  stage.ground(car.x, car.z, gndView);
  susp.snap(stage);
  carY = susp.y; groundPitch = susp.pitch; groundRoll = susp.roll; waterT = 0; flipT = 0;
  camSnap = true; sparks.clear(); car.scrapeV = 0; car.dmgV = 0; dent = null;
}
function respawn() {
  damageOf(body).reset();
  // 峠アタック中は最初からやり直す
  if (touge && state !== 'menu') { resetGame(); return; }
  const p = stage.respawn(car.x, car.z, car.heading);
  car.reset(p.x, p.z, p.heading);
  drift.fail('RESET');
  if (track) prevS = track.query(p.x, p.z, false).s;
  snapGround();
}
// 電車との衝突: 約 2 秒 はじかれた様子を見せてから、ぶつかった踏切の手前 (元いた側) へ戻す。遮断かんを折ったら知らせる
let barrierSeen = 0, trainHitSeen = -1;
function updateRailHits() {
  if (!town) return;
  if (town.barrierHits !== barrierSeen) { barrierSeen = town.barrierHits; showMsg('遮断かんを折りました', 1500, true); }
  const th = town.trainHit;
  if (!th) return;
  const el = town.crossings.time - th.at;
  if (trainHitSeen !== th.at) { trainHitSeen = th.at; showMsg('電車と衝突!', 2000, true); impact = 1; }
  if (el < 2) return;
  town.trainHit = null;
  if (touge) { resetGame(); return; }
  const p = town.respawnBeforeCrossing(th.gate, th.side) ?? stage.respawn(car.x, car.z, car.heading);
  car.reset(p.x, p.z, p.heading);
  drift.fail('RESET');
  snapGround();
}
function resetGame() {
  setupTouge();
  touge?.reset();
  resetCar();
  lapTime = 0; lapCount = 1; lastLap = null; sectorMask = 1; wrongWay = 0;
  needsReset = false;
  drift.reset();
  if (mode() === 'attack') { state = 'countdown'; countdown = 3.99; } else state = 'run';
  syncEyes(true);
}
function showMsg(text: string, ms = 1200, warn = false, small = false) {
  const el = $('msg'); el.textContent = text; el.className = warn ? 'warn' : small ? 'small' : ''; msgTimer = ms / 1000;
}

// ---------- menu ----------
/** 温度のバー (0..1 を 8 つの目盛りで) */
/** 4輪の荷重: 静止時 = 1。外側が重く (赤寄り)、内側が軽く (青寄り)、浮くと空 */
function loadCell(v: number) { const n = Math.max(0, Math.min(1, v / 2)); const h = 215 - 215 * n; return `<i style="background:hsl(${h.toFixed(0)},70%,${v < 0.08 ? 15 : 50}%)"></i>`; }
function wheelsHtml(w: number[]) { return `<span class="whl">${loadCell(w[0])}${loadCell(w[1])}<br>${loadCell(w[2])}${loadCell(w[3])}</span>`; }
function tempBar(v: number) { const n = Math.max(0, Math.min(8, Math.round(v * 8))); return '▮'.repeat(n) + '▯'.repeat(8 - n); }
function applySteerUI() { document.body.classList.toggle('steer-btn', settings.steerUI === 'button'); }
applySteerUI();

/**
 * 車の外装・内装は 作るのに 0.1〜0.6 秒かかる (ロフト形状の生成) ので、一度作ったものは 持っておく。
 * 差し替えるときは シーンから外す/つなぐだけ。GPU の資源も そのまま (全車種ぶんで 数 MB。作り直し・再コンパイルを避ける)。
 * メニューが開いている間に 他の車も 先に作って シェーダーも コンパイルしておく (prewarmCars)
 */
const carParts = new Map<string, { cockpit: CockpitLike; body: BodyLike }>([[carSpec.id, { cockpit, body }]]);
function partsOf(id: string) {
  let p = carParts.get(id);
  if (!p) { p = { cockpit: makeCockpit(id), body: makeBody(id) }; carParts.set(id, p); }
  return p;
}
let prewarmTimer = 0;
/** メニューを開いている間 (ゲームが止まっている間) に、まだ作っていない車を 1 台ずつ作って シェーダーを用意する */
function prewarmCars() {
  clearTimeout(prewarmTimer);
  const next = CARS.find((c) => !carParts.has(c.id) || !audio.hasLoops(c.sound));
  if (!next || state !== 'menu') return;
  prewarmTimer = window.setTimeout(() => {
    if (state !== 'menu') return;       // 走り出したら やめる (次にメニューを開いたとき 続ける)
    audio.prewarm(next.sound);          // エンジン音のループも (音声が始まっていれば)
    if (carParts.has(next.id)) { prewarmCars(); return; }
    const p = partsOf(next.id);
    try {   // 環境マップ・光を つけて シェーダーだけ先にコンパイル (初めて映す瞬間に 引っかからないように)
      p.cockpit.setLight({ day: 0.22, sunset: 0.15, night: 0.06 }[settings.tod]);
      p.cockpit.setEnvMap(world.envMap); p.body.setEnvMap(world.envMap);
      renderer.compile(p.cockpit.group, camera, world.scene); renderer.compile(p.body.group, camera, world.scene); renderer.compile(p.body.wheels, camera, world.scene);
    } catch { /* 先にコンパイルできなくても 初めて映すときに 作られる */ }
    prewarmCars();
  }, 400);
}

/**
 * 車を差し替える (読み込み直しなし)。ステージはそのまま、位置・向き・速度は引き継ぐ。
 * 外装・内装を つなぎ替える → 諸元・物理・視点・メーター・ドライブモードを合わせる。
 * 戻り値: 差し替えたか (同じ車なら false)
 */
function applyCar(id: string): boolean {
  const spec = carById(id);
  if (spec.id === carSpec.id) return false;
  const next = partsOf(spec.id);          // 先に用意する: 途中で失敗しても 元の車が残る
  const old = car;
  chassis.remove(cockpit.group); chassis.remove(body.group); carRoot.remove(body.wheels);
  carSpec = spec; cockpit = next.cockpit; body = next.body;
  damageOf(body).reset();
  chassis.add(cockpit.group); chassis.add(body.group); carRoot.add(body.wheels);
  // 物理: 新しい車に 位置・向き・速度 (横滑りも) を移す。ギアと回転は 速さに合う段へ
  const nc = new Car(spec);
  nc.reset(old.x, old.z, old.heading);
  if (old.vf > 1) nc.launch(old.vf);
  nc.vx = old.vx; nc.vz = old.vz; nc.omega = old.omega;
  nc.assist = ASSIST_VALUE[settings.assist]; nc.driftAssist = DRIFT_ASSIST_VALUE[settings.assist];
  car = nc;
  // 上下は そのまま 引き継ぐ (走りながらの 乗り換えで 揺れが 途切れない)
  const ns = new Body3D(nc);
  ns.copyFrom(susp);
  susp = ns;
  audio.setSpec(spec.sound, spec.REDLINE);
  car.driveMode = modeIdx();
  buildDriveRow();
  // 見た目: 環境・明るさ・視点・ミラー・視野角
  cockpit.setLight({ day: 0.22, sunset: 0.15, night: 0.06 }[settings.tod]);
  cockpit.setEnvMap(world.envMap); body.setEnvMap(world.envMap);
  cockpit.head.visible = view === 'chase';
  body.setCockpitView(view === 'cockpit');
  cockpit.setExteriorView?.(view === 'chase' && !!body.hasInterior);
  cockpit.group.visible = hasCockpit;
  syncEyes();
  sizeMirror();
  resize();
  return true;
}
function syncSeg() {
  document.querySelectorAll<HTMLElement>('.seg').forEach((seg) => {
    const key = seg.dataset.key as keyof Settings;
    seg.querySelectorAll('button').forEach((b) => b.classList.toggle('sel', b.dataset.v === settings[key]));
  });
}
// 車の選択肢は 車の一覧 (cars.ts) から作る
document.querySelector<HTMLElement>('.seg[data-key="car"]')!.innerHTML = CARS.map((c) => `<button data-v="${c.id}" title="${c.blurb}">${c.name}</button>`).join('');
buildDriveRow();
document.querySelectorAll<HTMLElement>('.seg').forEach((seg) => {
  seg.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b) return;
    const key = seg.dataset.key as keyof Settings;
    (settings as unknown as Record<string, string>)[key] = b.dataset.v!;
    saveSettings(settings);
    if (key === 'mode' || key === 'course') needsReset = true;
    if (key === 'mode') startMode = null;
    if (key === 'traffic' && town) town.traffic.maxAgents = trafficCount();
    if (key === 'trains' && town) town.trains.freq = settings.trains;
    if (key === 'stage') {
      // ステージは作り直しが重いので、読み込み直す
      $('loading').style.display = 'flex';
      setTimeout(() => location.reload(), 50);
      return;
    }
    if (key === 'car') {
      // 車は 読み込み直さずに差し替える (走っていた位置・向き・速度は そのまま)
      if (applyCar(settings.car)) {
        // 記録を競うモード (タイムアタック・峠・ドリフト) は 車が変わると 比べられないので やり直す
        if (mode() !== 'free') needsReset = true;
        toast(`${carSpec.name} に変更`);
      }
      syncSeg();
      return;
    }
    if (key === 'driveMode') { car.driveMode = modeIdx(); toast(`ドライブモード: ${car.spec.modes[car.driveMode].name}`); }
    if (key === 'quality') quality.setMode(settings.quality);
    if (key === 'tod') applyTod();
    if (key === 'steerUI') applySteerUI();
    if (key === 'assist') { car.assist = ASSIST_VALUE[settings.assist]; car.driftAssist = DRIFT_ASSIST_VALUE[settings.assist]; }
    syncSeg();
  });
});
$('help').innerHTML = isTouch
  ? '左: ハンドルを回す か ◀▶ボタン(メニューで切替・離すとまっすぐ戻る) ／ 右: アクセル・ブレーキ(止まって長押しでバック) ／ 画面ドラッグで見回し<br>HAND=サイドブレーキ KICK=クラッチキック(ドリフトのきっかけ) ⟲=コースに戻る 視点=車内/車外の切替'
  : 'W/↑ アクセル ・ S/↓ ブレーキ(止まって長押しでバック) ・ A D/←→ ハンドル(押し続けるほど切れる・高速ほどゆっくり) ・ Space サイドブレーキ ・ Shift/K クラッチキック(テールを出す)<br>ドラッグで見回し ・ C 視点切替(車内/車外) ・ R コースに戻る ・ M ドライブモード(対応車のみ) ・ Esc メニュー';

// 踏切の試験: いちばん近い踏切を 30 秒「列車が来る」ことにする (メニューのボタン・T キー)
function testTrain() {
  if (!town) return;
  town.trains.test(Math.random() < 0.5 ? 1 : -1, 20);
  showMsg('試験運転: 電車が 1 本、トンネルから出てきます', 2500, false, true);
}
function testCrossing() {
  if (!town) return;
  const n = town.crossings.nearest(car.x, car.z);
  if (!n) return;
  town.crossings.test(n.gate.lc.id, 30, Math.random() < 0.5 ? 1 : -1);
  showMsg(`踏切の試験: ${Math.round(n.d)} m 先の踏切 (${n.gate.lc.road.name})`, 2500, false, true);
}
$('trainTest').addEventListener('click', (e) => { e.stopPropagation(); testTrain(); void enterPlay(false); });
$('crossTest').addEventListener('click', (e) => { e.stopPropagation(); testCrossing(); void enterPlay(false); });
window.addEventListener('keydown', (e) => { if ((e.key === 't' || e.key === 'T') && state !== 'menu') testCrossing(); });

async function enterPlay(restart: boolean) {
  audio.start(); audio.resume();
  document.body.classList.add('playing');
  $('menu').style.display = 'none';
  if (isTouch) {
    try { await document.documentElement.requestFullscreen?.(); } catch { /* ignore */ }
    try { await (screen.orientation as unknown as { lock?: (o: string) => Promise<void> }).lock?.('landscape'); } catch { /* ignore */ }
    try { await (navigator as unknown as { wakeLock?: { request: (t: string) => Promise<unknown> } }).wakeLock?.request('screen'); } catch { /* ignore */ }
  }
  const arriving = arriveAt !== null;
  if (restart || needsReset || !startedOnce) { resetGame(); startedOnce = true; if (!arriving) audio.ignite(); }
  else state = pausedFrom;
  resize();
}
function openMenu() {
  if (state === 'menu') return;
  pausedFrom = state;
  state = 'menu';
  audio.suspend();
  $('menu').style.display = 'flex';
  $('restart').style.display = 'block';
  $('start').textContent = '再開';
  document.body.classList.remove('playing');
  prewarmCars();
}
$('start').addEventListener('click', () => void enterPlay(false));
$('restart').addEventListener('click', () => void enterPlay(true));
document.addEventListener('visibilitychange', () => { if (document.hidden) openMenu(); });

// ---------- マップ移動 ----------
/** 出入口を過ぎてから 暗くなりきるまで [s]。その間も 車は走り続ける */
const FADE_OUT = 0.9;
let travelling: { gate: Gate; t: number; done: boolean } | null = null;
function updateTravel(dt: number) {
  if (travelling) {
    travelling.t += dt;
    $('fade').style.opacity = String(Math.min(1, travelling.t / FADE_OUT));
    if (travelling.t >= FADE_OUT + 0.1 && !travelling.done) goTravel(travelling);
    return;
  }
  if (state !== 'run' || debugCam || !stage.gates) return;
  for (const g of stage.gates) {
    if (!inGate(g, car.x, car.z, car.vx, car.vz)) continue;
    travelling = { gate: g, t: 0, done: false };
    $('fade').classList.remove('in');
    showMsg(`${MAP_INFO[g.to.map].name} へ`, 1500, false, true);
    break;
  }
}
function goTravel(tr: { gate: Gate; done: boolean }) {
  tr.done = true;
  const g = tr.gate;
  saveArrival({ map: g.to.map, gate: g.to.gate, speed: Math.max(0, car.speed), from: g.name, at: Date.now() });
  settings.stage = g.to.map;
  if (startMode) settings.mode = startMode;      // 到着で フリーにしたモードは 元へ戻して保存
  saveSettings(settings);
  audio.suspend();
  const ld = $('loading');
  ld.classList.add('travel');
  $('ldName').textContent = MAP_INFO[g.to.map].name;
  $('ldSub').textContent = `${MAP_INFO[g.to.map].sub} ― ${g.name} から`;
  ld.style.display = 'flex';
  setTimeout(() => location.reload(), 30);
}
/** 到着のとき「タップで出発」を待つ (読み込み直しで止まった音を 操作で戻すため) */
function waitDeparture() {
  const ld = $('loading');
  ld.classList.add('travel', 'ready');
  ld.classList.toggle('touchdev', isTouch);
  $('ldName').textContent = MAP_INFO[stage.kind === 'city' ? 'city' : 'town'].name;
  $('ldSub').textContent = `${MAP_INFO[stage.kind === 'city' ? 'city' : 'town'].sub} ― ${arriveGate!.name} に着きました`;
  $('menu').style.display = 'none';
  const fade = $('fade');
  fade.style.opacity = '1';
  let gone = false;
  const go = () => {
    if (gone) return;
    gone = true;
    removeEventListener('keydown', key);
    ld.style.display = 'none';
    ld.classList.remove('ready', 'travel');
    void enterPlay(false);
    requestAnimationFrame(() => { fade.classList.add('in'); fade.style.opacity = '0'; });
  };
  const key = (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } };
  $('go').addEventListener('click', go);
  addEventListener('keydown', key);
}

// ---------- physics ----------
const PHYS_DT = 1 / 240;
let physAcc = 0;
let impact = 0;
let lastImpactSound = 0, lastLandSound = 0;
let landMax = 0;             // この フレームの 物理ステップの 中で いちばん 強い 着地 [m/s]
let scrapeLvl = 0;           // 擦れの 速さ (音・火花。少し 尾を 引く)

function stepPhysics() {
  stage.setLevel?.(susp.y);          // 立体交差・壁の 高さは いまの 車体の 高さで (飛び越え・落下)
  stage.ground(car.x, car.z, gnd);
  if (state === 'countdown') {
    car.idle(PHYS_DT, input.throttle);
  } else {
    car.update(PHYS_DT, input, gnd);
  }
  let hit = stage.collide(car);
  susp.step(PHYS_DT, stage);
  // 着地・底づき: 揺れと 着地音 (衝突音では ない)。ひどい 着地 (6 m/s 超) だけ 衝突あつかい (ドリフトの 失敗など)
  landMax = Math.max(landMax, susp.landing);
  if (susp.landing > 0.8) impact = Math.max(impact, Math.min(0.8, (susp.landing - 0.8) / 7));
  if (susp.landing > 6) hit = Math.max(hit, susp.landing * 0.5);
  hit = Math.max(hit, susp.cliff);                                   // 地形の 崖
  if (hit > 0) impact = Math.max(impact, Math.min(1, hit / 12));
  if (hit > 2.5) driftCrash = true;
  if (hit > 1.5 && performance.now() - lastImpactSound > 250) { lastImpactSound = performance.now(); audio.impact(Math.min(1, hit / 14)); }
}

function updateLap(dt: number) {
  if (!track) return;
  const q = track.query(car.x, car.z);
  const fwd = car.vx * q.tx + car.vz * q.tz;
  wrongWay = fwd < -3 ? wrongWay + dt : 0;
  if (mode() !== 'attack' || state !== 'run') { prevS = q.s; return; }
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

function updateTouge(dt: number) {
  if (!touge) return;
  const ev = touge.update(state === 'run' ? dt : 0, car.x, car.z);
  if (!ev) return;
  const d = (x: number | null) => (x === null ? '' : `  ${x <= 0 ? '−' : '+'}${Math.abs(x).toFixed(2)}`);
  if (ev.type === 'split') showMsg(`区間 ${ev.k + 1}  ${fmt(ev.time)}${d(ev.delta)}`, 2200, false, true);
  else if (ev.type === 'finish') showMsg(ev.best ? `BEST ${fmt(ev.time)}${d(ev.delta)}` : `GOAL ${fmt(ev.time)}${d(ev.delta)}`, 4000);
  else if (ev.type === 'dnf') showMsg(ev.reason === 'off' ? 'コースアウト ― R でやり直し' : '逆走 ― R でやり直し', 4000, true);
  else if (ev.type === 'wrong' && msgTimer <= 0) showMsg('逆走しています', 300, true);
}

// ---------- traffic ----------
const visPt = new THREE.Vector3();
const trafficVisible = (x: number, y: number, z: number) => frustum.containsPoint(visPt.set(x, y, z)) && Math.hypot(x - camWorld.x, z - camWorld.z) < (tier?.drawDist ?? 900);
const player = { x: 0, z: 0, y: 0, vx: 0, vz: 0, heading: 0 };
const trainEars = new TrainEars();
const earDir = new THREE.Vector3();
function updateTraffic(dt: number, now: number) {
  if (!town || !trafficScene) return;
  if (state !== 'menu') {
    projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projView);
    player.x = car.x; player.z = car.z; player.y = carY; player.vx = car.vx; player.vz = car.vz; player.heading = car.heading;
    town.traffic.update(dt, now / 1000, player, trafficVisible);
  }
  town.trains.update(dt);
  town.crossings.update(dt, town.trains.spans());
  // 警報音: 鳴っている踏切のうち いちばん近い所 (300 m で消える)
  let bell = 0;
  if (state !== 'menu') for (const g of town.crossings.gates) if (g.alarm) { const d = Math.hypot(g.lc.x - car.x, g.lc.z - car.z); bell = Math.max(bell, Math.max(0, 1 - d / 300) ** 1.6); }
  audio.bell(bell);
  // 電車の走行音 (近くの電車を 主にして 継ぎ目・走行音・インバータ・ブレーキ)
  const rail = town.railSide?.rail, ta = audio.trains();
  if (rail && ta) {
    camera.getWorldDirection(earDir);
    const h = Math.hypot(earDir.x, earDir.z) || 1;
    trainEars.update(rail, town.trains.trains, { x: camWorld.x, z: camWorld.z, vx: car.vx, vz: car.vz, dx: earDir.x / h, dz: earDir.z / h }, ta, state !== 'menu');
  }
  trafficScene.update(town.traffic, now, camWorld, trafficVisible, town.parked, scenery instanceof TownScene ? scenery.lotNear : undefined);
}

// ---------- frame ----------
let debugCam: number[] | null = null;
let headX = 0, headPitch = 0, shakeT = 0, dist = 0, roll = 0, pitch = 0;
// P4: 頭の 上下 (着地で 沈み、浮くと 少し 浮く)・車外カメラの 上下の 追従 (ばね)
let headY = 0, headV = 0, vyPrev = 0, camY = 0, camV = 0, camSnap = true, carYPrev = 0;
let hudT = 0;
let last = performance.now();
const camWorld = new THREE.Vector3();
const noise = (t: number) => Math.sin(t * 1.7) * 0.5 + Math.sin(t * 3.9 + 1.3) * 0.3 + Math.sin(t * 8.3 + 0.4) * 0.2;

function frame(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  frameCounter++;
  quality.frame(dt, state !== 'menu');

  if (input.pauseRequested) { input.pauseRequested = false; openMenu(); }
  if (input.modeRequested) { input.modeRequested = false; cycleDriveMode(); }
  // 目: 動いている途中の 押しは 受けつけない。開閉は モーター音つき、長押しは ウィンク
  if (input.eyesRequested) { input.eyesRequested = false; if (body.popup && !body.popup.moving) { body.popup.toggle(); audio.popupMotor([0, 0.07]); syncEyes(); } }
  if (input.winkRequested) { input.winkRequested = false; if (body.popup && !body.popup.moving) { body.popup.wink(); audio.popupMotor([0, 0.69]); } }
  {
    // ダメージの 走りへの 影響 (P6, 軽め): 空気抵抗・エンジンの 力・前輪の 向き
    const dm = damageOf(body);
    car.aeroMul = (body.popup ? 1 + 0.03 * body.popup.amount : 1) * dm.drag;
    car.dmgPower = dm.power; car.dmgPull = dm.pull;
  }
  if (input.viewRequested) { input.viewRequested = false; if (hasCockpit) setView(view === 'cockpit' ? 'chase' : 'cockpit'); }
  if (input.resetRequested) {
    input.resetRequested = false;
    if (state !== 'menu') respawn();
  }

  if (state !== 'menu') {
    input.update(dt, Math.abs(car.speed) * 3.6);
    if (state === 'countdown') {
      const before = Math.ceil(countdown);
      countdown -= dt;
      const after = Math.ceil(countdown);
      if (after !== before && after > 0) showMsg(String(after), 900);
      if (countdown <= 0) { state = 'run'; showMsg('GO!', 900); touge?.go(); }
    }
    // 固定ステップで積分 (フレームレートに依存しない挙動)。立体交差では いまの高さに近い路面を使う
    stage.setLevel?.(carY);
    physAcc = Math.min(physAcc + dt, 0.1);
    while (physAcc >= PHYS_DT) { stepPhysics(); physAcc -= PHYS_DT; }
    // 着地音 (0.2 秒に 1 回まで)・擦れ (音・火花)
    if (landMax > 1 && now - lastLandSound > 200) { lastLandSound = now; audio.land(landMax); }
    landMax = 0;
    scrapeLvl = Math.max(car.scrapeV, scrapeLvl * Math.exp(-dt * 12));
    if (car.scrapeV > 0) sparks.emit(dt, car.scrapeX, Number.isNaN(car.scrapeY) ? susp.y + 0.25 : car.scrapeY, car.scrapeZ, car.scrapeV, car.vx, car.vz);
    car.scrapeV = 0;
    // へこみ: この フレームで いちばん 強い 当たり (車から 見た 点で 取っておき、車体を 置いてから 渡す)
    if (car.dmgV > 3 && now - lastDent > 100) {
      lastDent = now;
      dent = { v: car.dmgV, x: car.dmgX, y: Number.isNaN(car.dmgY) ? 0.5 : car.dmgY, f: car.dmgF, nx: car.dmgNX, nf: car.dmgNF, up: car.dmgUp };
    }
    car.dmgV = 0;
    updateLap(dt);
    updateTouge(dt);
    // 海に落ちたら少し待って道路へ戻す
    waterT = gnd.water ? waterT + dt : 0;
    if (waterT > 0.6) { respawn(); showMsg('海に落ちました', 1200, true); }
    // ひっくり返ったら 少し 見せてから 道路へ 戻す
    flipT = susp.flipped ? flipT + dt : 0;
    if (flipT > 1.8) { respawn(); showMsg('横転しました', 1200, true); }
    updateRailHits();
    updateTravel(dt);
    dist += Math.abs(car.speed) * dt;
    if (mode() === 'drift' && state === 'run') {
      const onRoad = gnd.onRoad;
      let ev = driftCrash ? drift.fail('CRASH') : drift.update(dt, car.beta, Math.abs(car.speed) * 3.6, onRoad);
      driftCrash = false;
      if (ev?.type === 'bank') {
        showMsg(`+${ev.points}${ev.combo > 1 ? `  COMBO ×${drift.multiplier.toFixed(1)}` : ''}`, 1600, false, true);
        if (drift.total > bestDrift) { bestDrift = drift.total; saveBestDrift(bestDrift); }
      } else if (ev?.type === 'fail') showMsg(ev.reason === 'OFF' ? 'コース外' : ev.reason === 'SPIN' ? 'スピン' : 'クラッシュ', 1200, true);
      else if (ev?.type === 'switch') showMsg(`切り返し +${ev.points}`, 700, false, true);
      ev = null;
    } else driftCrash = false;
    audio.update({
      rpm: car.rpm,
      throttle: state === 'countdown' ? input.throttle : car.gear === -1 ? input.brake : input.throttle,
      load: car.load, boost: car.boost, speed: car.speed, slip: car.slip,
      offroad: gnd.onRoad ? 0 : 1,
      ground: Math.min(1, car.support * 1.5), scrape: scrapeLvl,
      gear: car.gear, limiter: car.limiter, shifting: car.shifting,
    });
  }

  // 車の姿勢: 路面の高さと傾き (坂・バンク) に合わせる
  stage.ground(car.x, car.z, gndView);
  carY = susp.y; groundPitch = susp.pitch; groundRoll = susp.roll;
  carRoot.position.set(car.x, carY, car.z);
  carRoot.rotation.order = 'YXZ';
  carRoot.rotation.set(groundPitch, car.heading, groundRoll);
  // へこみ: 車体の 座標 (右 +x・上 +y・前 −z) で 当たった 点を 世界へ
  if (dent) {
    carRoot.updateMatrixWorld(true);
    dmgP.set(dent.x, dent.y, -dent.f).applyMatrix4(carRoot.matrixWorld);
    if (dent.up) dmgN.set(0, 1, 0); else dmgN.set(dent.nx, 0, -dent.nf).transformDirection(carRoot.matrixWorld);
    damageOf(body).hit(dmgP, dmgN, dent.v);
    dent = null;
  }
  wheelTravel.attach(body.wheels);
  wheelTravel.update(dt, susp);
  sparks.update(dt);
  // 頭: 座席の ばねに 乗った おもり。車体の 上下の 加速度で 振られる (浮くと 軽く 浮き、着地で 沈んで 戻る)
  {
    const ay = THREE.MathUtils.clamp((susp.vy - vyPrev) / Math.max(dt, 1e-3), -200, 200);
    vyPrev = susp.vy;
    const n = Math.ceil(dt / 0.01), h = dt / n, w = 2 * Math.PI * 1.8;
    for (let k = 0; k < n; k++) { headV += (-w * w * headY - 2 * 0.6 * w * headV - ay * 0.35) * h; headY += headV * h; }
    if (Math.abs(headY) > 0.06) { headY = Math.sign(headY) * 0.06; headV *= 0.3; }
    if (camSnap) { headY = headV = 0; }
  }

  // 頭の動き (加速度で振られる) + 路面振動
  const offroad = gndView.onRoad ? 0 : 1;
  shakeT += dt * (6 + Math.abs(car.speed) * 0.6);
  const amp = (0.0012 + Math.abs(car.speed) * 0.00003) * (1 + offroad * 7);
  const sx = noise(shakeT) * amp * 0.6, sy = noise(shakeT * 1.31 + 9) * amp;
  impact *= Math.exp(-dt * 6);
  const tx = THREE.MathUtils.clamp(-car.latAcc * 0.0055, -0.07, 0.07);
  const tp = THREE.MathUtils.clamp(car.longAcc * 0.0028, -0.04, 0.03);
  headX += (tx - headX) * Math.min(1, dt * 5);
  headPitch += (tp - headPitch) * Math.min(1, dt * 5);
  // 車体のロール・ピッチ (サスペンションの動き。GT系の固めの足: 1G で約1.5°)
  // 車体の傾き: 背の高い車 (BODY_MOTION > 1) ほど 大きく、ゆっくり 傾く (ばねが柔らかく 重心が高い)
  const bm = car.spec.BODY_MOTION, bk = Math.min(1, dt * 7 / Math.sqrt(bm));
  roll += (THREE.MathUtils.clamp(car.latAcc * 0.0027 * bm, -0.04 * bm, 0.04 * bm) - roll) * bk;
  pitch += (THREE.MathUtils.clamp(car.longAcc * 0.0016 * Math.sqrt(bm), -0.025 * Math.sqrt(bm), 0.02 * Math.sqrt(bm)) - pitch) * bk;
  chassis.rotation.set(pitch, 0, roll);
  body.update(dt, car.vf, car.delta);
  body.setLights(settings.tod === 'night', state === 'run' && car.gear !== -1 ? input.brake : 0);

  if (view === 'cockpit') {
    camY = carY; camV = 0;
    camera.position.set(cockpit.eye.x + headX + sx, cockpit.eye.y + sy + headY + impact * 0.03 * Math.sin(now * 0.05), cockpit.eye.z - headPitch * 1.2);
    camera.rotation.set(BASE_PITCH + input.lookPitch + headPitch + headY * 0.5 + sy * 0.6 + impact * 0.04, input.lookYaw + sx * 0.5, -headX * 0.25);
  } else {
    // 車外: 少し遅れて車の後ろへ回り込む。ドラッグで周囲を見回せる
    const want = car.heading + input.lookYaw;
    // 追従の速さ: 向きのずれが大きいほど速く追う。離したあとも画面が回り続けて 勝手に曲がっているように見えるのを避ける
    const dyaw = Math.atan2(Math.sin(want - chaseYaw), Math.cos(want - chaseYaw));
    chaseYaw += dyaw * Math.min(1, dt * (4.5 + 5 * Math.min(1, Math.abs(dyaw) / 0.25)));
    const bx = Math.sin(chaseYaw), bz = Math.cos(chaseYaw), D = carSpec.VIEW.chaseDist * input.zoom;
    const cx = car.x + bx * D, cz = car.z + bz * D;
    // 坂の下から見上げても地面に潜らないように
    const floor = stage.ground(cx, cz, gndCam).y + 0.5;
    // 上下は ばねで 追う: 坂は ぴたりと 追い (速さも 合わせる)、跳ねた・着地した 時だけ 少し 遅れて 沈む・戻る
    const vyCar = (carY - carYPrev) / Math.max(dt, 1e-3);   // 車の 上下の 速さ (このフレームの 動きから: 坂は ずれなく 追う)
    if (camSnap || Math.abs(carY - camY) > 4) { camY = carY; camV = vyCar; }
    else {
      const n = Math.ceil(dt / 0.01), h = dt / n, w = 2 * Math.PI * 2;
      for (let k = 0; k < n; k++) { camV += (w * w * (carY - camY) + 2 * 0.7 * w * (vyCar - camV)) * h; camY += camV * h; }
      camY = THREE.MathUtils.clamp(camY, carY - 0.3, carY + 0.3);
    }
    const ish = impact * 0.12;
    const ix = noise(now * 0.031) * ish, iy = noise(now * 0.027 + 5) * ish;
    camera.position.set(cx + ix * bz, Math.max(floor, camY + iy + THREE.MathUtils.clamp((carSpec.VIEW.chaseHeight - input.lookPitch * 3) * Math.sqrt(input.zoom), 0.5, 9)), cz - ix * bx);
    camera.lookAt(car.x - bx * carSpec.VIEW.lookAhead, (carY + camY) / 2 + carSpec.VIEW.lookHeight, car.z - bz * carSpec.VIEW.lookAhead);
  }
  camSnap = false; carYPrev = carY;
  if (debugCam) {      // 検証用の自由なカメラ (window.__game.setDebugCam)
    if (camera.parent !== world.scene) world.scene.add(camera);
    camera.position.set(debugCam[0], debugCam[1], debugCam[2]);
    camera.lookAt(debugCam[3], debugCam[4], debugCam[5]);
  }
  // 車内: ハンドルは実舵角 × ステアリングギア比 (ロック to ロック 約1.5回転)、針、ペダル、手足
  cockpit.update({
    dt, wheelAngle: THREE.MathUtils.clamp(car.delta * 9, -4.7, 4.7),
    throttle: state === 'run' || state === 'countdown' ? input.throttle : 0,
    brake: state === 'run' ? input.brake : 0,
    gear: car.gear, rpm: car.rpm, boost: car.boost, kmh: Math.abs(car.speed) * 3.6, headX,
    mode: car.spec.modes[Math.min(car.driveMode, car.spec.modes.length - 1)].id, redline: car.spec.REDLINE, gearMax: car.spec.GEARS.length,
  });

  // HUD (10Hz)
  hudT += dt;
  if (hudT > 0.1) {
    hudT = 0;
    $('speed').textContent = `${car.gear === -1 ? 'R' : car.gear === 0 ? 'N' : car.spec.CVT ? 'D' : car.gear}  ${Math.round(Math.abs(car.speed) * 3.6)} km/h`;
    const dmgLvl = damageOf(body).level;
    $('temps').innerHTML = `<span class="${car.tireTemp < 0.6 ? 'cold' : car.tireTemp > 1.3 ? 'hot' : ''}">TIRE ${tempBar(car.tireTemp / 1.6)}</span> <span class="${car.brakeTemp > 0.7 ? 'hot' : ''}">BRAKE ${tempBar(car.brakeTemp / 1.6)}</span>${car.brakeLock > 0.3 ? ' <span class="hot">LOCK</span>' : ''}${dmgLvl > 0.02 ? ` <span class="${dmgLvl > 0.5 ? 'hot' : ''}">DMG ${tempBar(dmgLvl)}</span>` : ''} ${wheelsHtml(car.wheelLoad)}`;
    if (touge) {
      const st = touge.state === 'done' ? 'GOAL' : touge.state === 'dnf' ? 'DNF' : `${Math.max(0, Math.min(100, (touge.progress / touge.course.length) * 100)).toFixed(0)}%`;
      $('lapinfo').innerHTML = `${touge.course.name} ・ ${st}<div class="big">${fmt(touge.time)}</div>BEST ${fmt(touge.best)}`;
      cockpit.drawInfo([`峠アタック ${touge.course.name}`, fmt(touge.time)]);
    } else if (mode() === 'attack') {
      $('lapinfo').innerHTML = `LAP ${lapCount}<div class="big">${fmt(lapTime)}</div>LAST ${fmt(lastLap)} ／ BEST ${fmt(bestLap)}`;
      cockpit.drawInfo([`TIME ATTACK  LAP ${lapCount}`, fmt(lapTime)]);
    } else if (mode() === 'drift') {
      $('lapinfo').innerHTML = `DRIFT SCORE<div class="big">${drift.total.toLocaleString()}</div>BEST ${bestDrift.toLocaleString()}`;
      cockpit.drawInfo(['DRIFT SCORE', drift.total.toLocaleString()]);
    } else {
      $('lapinfo').textContent = gndView.road;
      cockpit.drawInfo(['FREE DRIVE  ODO', `${(dist / 1000).toFixed(1)} km`]);
    }
    $('drift').innerHTML = mode() === 'drift' && drift.active
      ? `<div class="chain">+${Math.round(drift.chain).toLocaleString()}</div><div class="sub">${Math.round(drift.angle)}° ・ ×${drift.multiplier.toFixed(1)}</div>` : '';
    if (wrongWay > 1.5 && msgTimer <= 0) showMsg('逆走しています', 300, true);
    const fs = forestScene?.enabled ? forestScene.stats() : null;
    $('dbg').textContent = `${Math.round(quality.lastFps)}fps ${quality.current.label}${quality.auto ? '(自動)' : ''} ${quality.refreshHz}Hz`
      + (forestScene ? (fs ? ` 木${fs.calls}命令・${(fs.tris / 1e4).toFixed(1)}万△` : ' 木OFF') : '');
  }
  if (msgTimer > 0) { msgTimer -= dt; if (msgTimer <= 0) $('msg').textContent = ''; }

  // ヘッドライト
  const fx = -Math.sin(car.heading), fz = -Math.cos(car.heading);
  world.headlight.position.set(car.x + fx * 2.32, carY + 0.66, car.z + fz * 2.32);   // ノーズの少し前 (車体の内側を照らさない)
  world.headlight.target.position.set(car.x + fx * 30, carY + Math.tan(groundPitch) * 30, car.z + fz * 30);
  world.headlight.target.updateMatrixWorld();
  // 目を閉じている (リトラクタブルが寝ている) あいだは 前を照らさない
  const dmg = damageOf(body);
  dmg.update();
  world.headlight.intensity = world.headlightBase * (body.popup ? THREE.MathUtils.smoothstep(body.popup.amount, 0.75, 1) : 1) * dmg.headlight;

  // ---- 描画 ----
  updateTraffic(dt, now);
  carRoot.updateMatrixWorld(true);
  camera.updateMatrixWorld(true);
  camera.getWorldPosition(camWorld);
  world.update(carRoot.position, fx, fz, camWorld, camera);
  if (minimap && frameCounter % 2 === 0) minimap.draw(car.x, car.z, car.heading, car.speed, town?.trains.trains);
  if (tier.shadows) renderer.shadowMap.needsUpdate = true;

  // ミラー: 視界に入っている時だけ、ティアの間隔で描く
  if (view === 'cockpit' && frameCounter % tier.mirrorEvery === 0 && mirrorVisible()) {
    updateMirrorCamera();
    mirrorCam.updateMatrixWorld(true);
    cockpit.mirrorAssembly.visible = false; // 車内も映すが、ミラー自身は除く
    renderer.setRenderTarget(mirrorRT);
    renderer.render(world.scene, mirrorCam);
    renderer.setRenderTarget(null);
    cockpit.mirrorAssembly.visible = true;
  }
  renderer.render(world.scene, camera);
}

// ---------- boot ----------
car.assist = ASSIST_VALUE[settings.assist];
car.driftAssist = DRIFT_ASSIST_VALUE[settings.assist];
applyTod();
cockpit.head.visible = false;
body.setCockpitView(true);
cockpit.group.visible = hasCockpit;
if (!hasCockpit) setView('chase');
const firstArrive = arriveAt;
resetCar();
if (firstArrive) { arriveAt = firstArrive; waitDeparture(); }   // resetCar で使った到着を 出発の時にもう一度
else $('loading').style.display = 'none';
syncSeg();
QualityManager.calibrate().then((hz) => {
  prewarmCars();
  quality.refreshHz = hz;
  quality.setMode(settings.quality);
  resize();
  last = performance.now();
  renderer.setAnimationLoop(frame);
});

// デバッグ/テスト用
(window as unknown as { __game: unknown }).__game = { get car() { return car; }, applyCar, audio, drift, track, stage, scenery, world, settings, quality, input, get cockpit() { return cockpit; }, get body() { return body; }, camera, setView, renderer, get state() { return state; },
  setDebugCam: (c: number[] | null) => { debugCam = c; if (!c) setView(view); else { body.setCockpitView(false); cockpit.setExteriorView?.(!!body.hasInterior); } },
  place: (x: number, z: number, heading: number, y: number) => { car.reset(x, z, heading); stage.setLevel?.(y); snapGround(); },
  get touge() { return touge; }, traffic: town?.traffic,
  get susp() { return susp; }, get damage() { return damageOf(body); }, sparks, wheelTravel, get headY() { return headY; }, get camY() { return camY; },
  launch: (v: number) => car.launch(v), get travelling() { return travelling; }, arrival, arriveGate };
