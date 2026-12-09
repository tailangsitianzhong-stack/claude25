/**
 * 車内 (90年代の国産FRスポーツクーペ。R33 GT-R の雰囲気をイメージ。ロゴ類は入れない)
 *
 * 寸法の基準
 * - 車体: 全高 1.36m / 全幅 1.78m クラス、右ハンドル
 * - ドライバー: 身長 175cm 男性。H点 (y0.39, z0.12)、背もたれ 22°、肩 (y0.85, z0.31)、目 (y1.09, z0.26)
 *   上腕 0.30 / 前腕 0.27 / 大腿 0.44 / 下腿 0.43 m
 * - ハンドル: 直径 370mm、傾き 24°、中心は H点の 0.41m 前・0.385m 上。10時10分で握る
 *
 * 車ローカル座標: x=右, y=上 (地面=0), z=後ろ (前方は -z)
 *
 * 静的な部品は材質ごとに 1 メッシュへ結合 (ドローコール削減)。
 * メーターは文字盤を 1 回だけ描き、針は 3D メッシュで回す (毎フレームのテクスチャ転送なし)。
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { makeCanvas, mulberry32 } from './textures';

export const EYE = new THREE.Vector3(0.36, 1.094, 0.257);
export const MIRROR_W = 0.25;
export const MIRROR_H = 0.068;

const DX = 0.36;                                   // 運転席の中心 x
const SHOULDER_L = new THREE.Vector3(DX - 0.2, 0.854, 0.317);
const SHOULDER_R = new THREE.Vector3(DX + 0.2, 0.854, 0.317);
const HIP_L = new THREE.Vector3(DX - 0.09, 0.4, 0.14);
const HIP_R = new THREE.Vector3(DX + 0.09, 0.4, 0.14);
const UPPER_ARM = 0.32, FOREARM = 0.27, THIGH = 0.44, SHIN = 0.43;
const WRIST_D = 0.085;                            // リム中心 → 手首
// H点→ハンドル中心 水平 0.41m / 目→ハンドル中心 0.6m (実車のスポーツクーペ相当)
const WHEEL_POS = new THREE.Vector3(DX, 0.775, -0.29);
const PEDAL_Z = -0.84;
const WHEEL_TILT = (24 * Math.PI) / 180;
const WHEEL_R = 0.185;
const SHIFT_PIVOT = new THREE.Vector3(0.04, 0.43, -0.07);
const SHIFT_LEN = 0.15;

export interface CockpitState {
  dt: number;
  wheelAngle: number;   // ハンドル回転 [rad] 右回し=正
  throttle: number;
  brake: number;
  gear: number;         // -1=R, 0=N, 1..5
  rpm: number;
  boost: number;        // ターボの過給 0..1
  kmh: number;
  headX: number;        // 頭の横揺れ (肩も少しつられる)
  mode?: string;        // ドライブモードの名前 (STRADA など。デジタルメーター用)
  redline?: number;     // レッドゾーンの回転数
  gearMax?: number;
}

/** 車内クラスの共通の窓口 (R33 の Cockpit とアヴェンタドールの AventadorCockpit) */
export interface CockpitLike {
  readonly group: THREE.Group;
  readonly head: THREE.Group;
  readonly eye: THREE.Vector3;
  readonly mirror: THREE.Mesh;
  readonly mirrorAssembly: THREE.Group;
  readonly mirrorCenter: THREE.Vector3;
  readonly mirrorRight: THREE.Vector3;
  readonly mirrorUp: THREE.Vector3;
  readonly mirrorNormal: THREE.Vector3;
  readonly mirrorW: number;
  readonly mirrorH: number;
  setLight(k: number): void;
  setEnvMap(tex: THREE.Texture | null): void;
  /** 車外視点で 車体が 内装を 持つとき: 運転手 (と 手が 握る ハンドル) だけを 残す */
  setExteriorView?(v: boolean): void;
  update(s: CockpitState): void;
  drawInfo(lines: string[], force?: boolean): void;
}

// ---------- 小物 ----------
export const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export const UP = v3(0, 1, 0);
function mat(pos: THREE.Vector3 | [number, number, number], rot?: [number, number, number] | THREE.Quaternion, scale?: [number, number, number]) {
  const p = Array.isArray(pos) ? v3(...pos) : pos;
  const q = rot instanceof THREE.Quaternion ? rot : new THREE.Quaternion().setFromEuler(new THREE.Euler(...(rot ?? [0, 0, 0]), 'YXZ'));
  return new THREE.Matrix4().compose(p, q, scale ? v3(...scale) : v3(1, 1, 1));
}
const rbox = (w: number, h: number, d: number, r = 0.012, seg = 2) =>
  new RoundedBoxGeometry(w, h, d, seg, Math.min(r, w / 2 - 1e-4, h / 2 - 1e-4, d / 2 - 1e-4));

/** (z, y) の断面を x0..x1 に押し出す。pts は車座標の (z, y)。 */
function extrudeZY(pts: [number, number][], x0: number, x1: number, bevel = 0) {
  const s = new THREE.Shape();
  pts.forEach(([z, y], i) => (i ? s.lineTo(-z, y) : s.moveTo(-z, y)));
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, {
    depth: x1 - x0 - bevel * 2, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 6,
  });
  // shape(x=-z, y) / 押し出し方向 → 車の x
  g.applyMatrix4(new THREE.Matrix4().set(0, 0, 1, x0 + bevel, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 0, 1));
  return g;
}
/** 2次ベジェを折れ線に */
export function quad(a: [number, number], c: [number, number], b: [number, number], n = 6): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 1; i <= n; i++) {
    const t = i / n, u = 1 - t;
    out.push([u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]]);
  }
  return out;
}

export function noiseTex(seed: number, base: number, amp: number, size = 256, pattern?: (ctx: CanvasRenderingContext2D, s: number) => void) {
  const { c, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size), rnd = mulberry32(seed);
  for (let i = 0; i < size * size; i++) {
    const n = base + (rnd() - 0.5) * amp;
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = n; img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  pattern?.(ctx, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4;
  return t;
}

/** 静的メッシュを材質ごとにまとめて 1 メッシュにする (UV を残す。織り目などのテクスチャ用) */
export class Batcher {
  private buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
  add(geo: THREE.BufferGeometry, material: THREE.Material, m?: THREE.Matrix4) {
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    if (m) g.applyMatrix4(m);
    if (!g.getAttribute('uv')) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.getAttribute('position').count * 2), 2));
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
    g.clearGroups();
    const list = this.buckets.get(material) ?? [];
    list.push(g); this.buckets.set(material, list);
  }
  build(parent: THREE.Object3D) {
    for (const [m, list] of this.buckets) {
      const merged = mergeGeometries(list, false);
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, m);
      mesh.castShadow = !m.transparent;
      mesh.receiveShadow = true;
      parent.add(mesh);
    }
    this.buckets.clear();
  }
}

/** グループの直下の (子を持たない) メッシュを 材質ごとに 1 つへまとめる。位置・向きは 焼き込む */
export function mergeChildren(g: THREE.Group) {
  const by = new Map<THREE.Material, { geos: THREE.BufferGeometry[]; shadow: boolean; order: number }>();
  for (const o of [...g.children]) {
    const m = o as THREE.Mesh;
    if (!m.isMesh || m.children.length || Array.isArray(m.material)) continue;
    m.updateMatrix();
    const geo = (m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone()).applyMatrix4(m.matrix);
    if (!geo.getAttribute('uv')) geo.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(geo.getAttribute('position').count * 2), 2));
    for (const k of Object.keys(geo.attributes)) if (!['position', 'normal', 'uv'].includes(k)) geo.deleteAttribute(k);
    geo.clearGroups();
    const e = by.get(m.material) ?? { geos: [], shadow: false, order: m.renderOrder };
    e.geos.push(geo); e.shadow ||= m.castShadow; by.set(m.material, e);
    g.remove(m);
  }
  for (const [mat, e] of by) {
    const merged = mergeGeometries(e.geos, false);
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = e.shadow; mesh.receiveShadow = true; mesh.renderOrder = e.order;
    g.add(mesh);
  }
}

/** 2関節 IK: 根元 S → 先端 T。pole の方向へ関節を曲げる */
export function solveIK(S: THREE.Vector3, T: THREE.Vector3, L1: number, L2: number, pole: THREE.Vector3, outJoint: THREE.Vector3, outEnd: THREE.Vector3) {
  const d = T.clone().sub(S);
  const dist = clamp(d.length(), Math.abs(L1 - L2) + 1e-3, (L1 + L2) * 0.999);
  const dir = d.normalize();
  outEnd.copy(S).addScaledVector(dir, dist);
  const a = (L1 * L1 - L2 * L2 + dist * dist) / (2 * dist);
  const h = Math.sqrt(Math.max(0, L1 * L1 - a * a));
  const perp = pole.clone().addScaledVector(dir, -pole.dot(dir)).normalize();
  outJoint.copy(S).addScaledVector(dir, a).addScaledVector(perp, h);
}

/** 長さ 1 (y 方向、中心原点) の部品を A→B に合わせる */
export function placeSegment(o: THREE.Object3D, A: THREE.Vector3, B: THREE.Vector3) {
  const d = B.clone().sub(A);
  o.position.copy(A).addScaledVector(d, 0.5);
  o.quaternion.setFromUnitVectors(UP, d.clone().normalize());
  o.scale.set(1, d.length(), 1);
}

// ---------- 計器 ----------
export interface DialSpec { cx: number; cy: number; r: number; start: number; sweep: number; max: number }

export function drawDial(ctx: CanvasRenderingContext2D, d: DialSpec, o: { major: number; minor: number; label: (v: number) => string; red?: number; title?: string; sub?: string; font: number }) {
  const { cx, cy, r } = d;
  ctx.save(); ctx.translate(cx, cy);
  const g = ctx.createRadialGradient(0, 0, r * 0.2, 0, 0, r);
  g.addColorStop(0, '#16181c'); g.addColorStop(1, '#08090b');
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#3a3e45'; ctx.lineWidth = r * 0.03; ctx.stroke();
  const ang = (v: number) => d.start + (v / d.max) * d.sweep;
  if (o.red !== undefined) {
    ctx.strokeStyle = '#c8251b'; ctx.lineWidth = r * 0.09;
    ctx.beginPath(); ctx.arc(0, 0, r * 0.86, ang(o.red), ang(d.max)); ctx.stroke();
  }
  for (let v = 0; v <= d.max + 1e-6; v += o.minor) {
    const a = ang(v), big = Math.abs(v / o.major - Math.round(v / o.major)) < 1e-6;
    ctx.strokeStyle = o.red !== undefined && v >= o.red ? '#ff5a4a' : '#e9eef4';
    ctx.lineWidth = big ? r * 0.035 : r * 0.015;
    const r0 = r * (big ? 0.78 : 0.84);
    ctx.beginPath(); ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0); ctx.lineTo(Math.cos(a) * r * 0.93, Math.sin(a) * r * 0.93); ctx.stroke();
    const text = big ? o.label(v) : '';
    if (text) {
      ctx.fillStyle = '#eef2f6'; ctx.font = `${o.font}px "Helvetica Neue", Arial, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(text, Math.cos(a) * r * 0.62, Math.sin(a) * r * 0.62);
    }
  }
  ctx.fillStyle = '#9aa3ad'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  if (o.title) { ctx.font = `bold ${o.font * 0.8}px Arial`; ctx.fillText(o.title, 0, r * 0.38); }
  if (o.sub) { ctx.font = `${o.font * 0.6}px Arial`; ctx.fillText(o.sub, 0, r * 0.56); }
  ctx.restore();
}

export class Needle {
  private mesh: THREE.Mesh;
  constructor(parent: THREE.Object3D, private spec: DialSpec, W: number, H: number, PW: number, PH: number, color = 0xff6a1a) {
    const len = (spec.r / W) * PW * 0.9;
    const geo = new THREE.BoxGeometry(len, Math.max(0.0022, len * 0.045), 0.0015).translate(len * 0.4, 0, 0);
    this.mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, toneMapped: false }));
    this.mesh.position.set((spec.cx / W - 0.5) * PW, (0.5 - spec.cy / H) * PH, 0.003);
    parent.add(this.mesh);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(len * 0.09, len * 0.09, 0.004, 14).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.4 }));
    cap.position.copy(this.mesh.position).setZ(0.004); parent.add(cap);
  }
  set(v: number) {
    const a = this.spec.start + clamp(v / this.spec.max, 0, 1) * this.spec.sweep;
    this.mesh.rotation.z = -a;
  }
}

interface Limb { upper: THREE.Mesh; lower: THREE.Mesh; j0: THREE.Mesh; j1: THREE.Mesh; j2: THREE.Mesh }
interface Pose { p: THREE.Vector3; q: THREE.Quaternion }

// ======================================================================

export class Cockpit implements CockpitLike {
  readonly group = new THREE.Group();
  readonly eye = EYE;
  readonly mirrorW = MIRROR_W;
  readonly mirrorH = MIRROR_H;
  readonly mirror: THREE.Mesh;
  /** ミラー本体 (ミラー描画中は隠す: 自分自身を映すとフィードバックループになる) */
  readonly mirrorAssembly = new THREE.Group();
  readonly mirrorCenter = new THREE.Vector3();
  readonly mirrorRight = new THREE.Vector3();
  readonly mirrorUp = new THREE.Vector3();
  readonly mirrorNormal = new THREE.Vector3();

  private mats: THREE.MeshStandardMaterial[] = [];
  private envMats: THREE.MeshStandardMaterial[] = [];
  private wheelSpin = new THREE.Group();
  private wheelTilt = new THREE.Group();
  private interiorParts: THREE.Object3D[] = [];
  private needles: Record<string, Needle> = {};
  private lcd = makeCanvas(256, 64);
  private lcdTex: THREE.CanvasTexture;
  private lastInfo = '';
  private pedals = { gas: new THREE.Group(), brake: new THREE.Group(), clutch: new THREE.Group() };
  private shifter = new THREE.Group();
  private arm: Record<'L' | 'R', Limb>;
  private leg: Record<'L' | 'R', Limb>;
  private hand = { L: new THREE.Group(), R: new THREE.Group() };
  private shoe = { L: new THREE.Group(), R: new THREE.Group() };
  /** 頭 (車外視点でだけ表示。車内視点ではカメラが頭の中にある) */
  readonly head = new THREE.Group();

  // アニメーション状態
  private shiftAnim = 1;          // 0..1 (1=完了)
  private shiftFrom = 1;
  private shiftTo = 1;
  private footOnBrake = 0;        // 0=アクセル, 1=ブレーキ
  private oilTemp = 78;

  constructor(mirrorTex: THREE.Texture) {
    const B = new Batcher();

    // ---------------- 材質 ----------------
    const grain = noiseTex(3, 128, 26);
    const fabricTex = noiseTex(5, 120, 40, 256, (ctx, s) => {
      for (let y = 0; y < s; y += 4) { ctx.fillStyle = 'rgba(0,0,0,0.10)'; ctx.fillRect(0, y, s, 1); }
      for (let x = 0; x < s; x += 16) { ctx.fillStyle = 'rgba(255,255,255,0.06)'; ctx.fillRect(x, 0, 3, s); }
    });
    const carpetTex = noiseTex(8, 110, 70);
    const leatherTex = noiseTex(9, 120, 30, 128);
    fabricTex.repeat.set(3, 3); carpetTex.repeat.set(4, 4); grain.repeat.set(6, 6);
    const M = (p: THREE.MeshStandardMaterialParameters, fill = true) => {
      const m = new THREE.MeshStandardMaterial(p);
      if (fill) this.mats.push(m);
      return m;
    };
    const dash = M({ color: 0x2a2b2e, roughness: 0.82, map: grain });
    const dashTop = M({ color: 0x1f2022, roughness: 0.95, map: grain });
    const trim = M({ color: 0x46484d, roughness: 0.7, map: grain });
    const trimDark = M({ color: 0x1c1d1f, roughness: 0.6 });
    const headliner = M({ color: 0x8e8b85, roughness: 0.95, map: carpetTex });
    const carpet = M({ color: 0x2a2a2c, roughness: 1, map: carpetTex });
    const fabric = M({ color: 0x55575c, roughness: 0.95, map: fabricTex });
    const bolster = M({ color: 0x2b2c30, roughness: 0.9, map: fabricTex });
    const leather = M({ color: 0x1d1d1f, roughness: 0.55, map: leatherTex });
    const metal = M({ color: 0x9aa0a6, roughness: 0.3, metalness: 0.9 });
    const rubber = M({ color: 0x1a1a1a, roughness: 0.85 });
    const black = M({ color: 0x0c0c0d, roughness: 0.5 });
    const jacket = M({ color: 0x4f5766, roughness: 0.85, map: fabricTex });
    const jeans = M({ color: 0x2d3a55, roughness: 0.9, map: carpetTex });
    const glove = M({ color: 0x3a2619, roughness: 0.5, map: leatherTex });
    const skin = M({ color: 0xc89a7c, roughness: 0.7 });
    const belt = M({ color: 0x2a2a2e, roughness: 0.8, map: fabricTex });
    const shoeM = M({ color: 0x202020, roughness: 0.6 });
    const glass = new THREE.MeshStandardMaterial({ color: 0x8fa6b8, roughness: 0.05, metalness: 0, transparent: true, opacity: 0.07, depthWrite: false, side: THREE.DoubleSide });
    this.envMats.push(metal, glass);

    // ---------------- 床・トーボード・トンネル ----------------
    B.add(new THREE.BoxGeometry(1.46, 0.03, 2.2), carpet, mat([0, 0.16, 0.45]));
    B.add(extrudeZY([[-0.98, 0.16], [-0.7, 0.16], [-0.98, 0.5]], -0.72, 0.72), carpet);
    B.add(extrudeZY([[-0.45, 0.16], [0.55, 0.16], [0.55, 0.36], [-0.45, 0.33]], -0.13, 0.13), carpet);

    // ---------------- ダッシュボード ----------------
    const lowerFace: [number, number][] = [...quad([-0.45, 0.66], [-0.47, 0.58], [-0.56, 0.57]), [-0.95, 0.5], [-0.95, 0.8]];
    const plainDash: [number, number][] = [[-0.8, 0.895], [-0.62, 0.91], ...quad([-0.62, 0.91], [-0.44, 0.905], [-0.43, 0.85]), [-0.45, 0.66], ...lowerFace];
    B.add(extrudeZY(plainDash, -0.72, 0.12, 0.004), dash);                                     // 助手席側
    B.add(extrudeZY([                                                                          // 運転席側: メーターフードと奥のメーター部
      [-0.8, 0.895], [-0.68, 0.932], ...quad([-0.68, 0.932], [-0.42, 0.936], [-0.405, 0.912]), [-0.42, 0.898], [-0.5, 0.895],
      [-0.565, 0.89], [-0.565, 0.74], [-0.47, 0.735], [-0.455, 0.7], [-0.45, 0.66], ...lowerFace,
    ], 0.12, 0.6, 0.004), dash);
    B.add(extrudeZY(plainDash, 0.6, 0.72, 0.004), dash);                                         // 右端
    B.add(new THREE.BoxGeometry(1.4, 0.004, 0.13), dashTop, mat([0, 0.913, -0.72]));             // 上面のフェルト調
    for (let i = 0; i < 18; i++) B.add(new THREE.BoxGeometry(0.06, 0.003, 0.012), black, mat([-0.62 + i * 0.073, 0.912, -0.775]));  // デフロスター
    B.add(extrudeZY([[-0.47, 0.7], [-0.47, 0.55], [-0.62, 0.52], [-0.62, 0.7]], 0.2, 0.52), dash);  // コラム下カバー
    for (const x of [-0.62, 0.64]) {                                                             // 両端のベント
      B.add(rbox(0.1, 0.06, 0.03, 0.01), trimDark, mat([x, 0.83, -0.43]));
      for (let i = 0; i < 4; i++) B.add(new THREE.BoxGeometry(0.085, 0.004, 0.02), trim, mat([x, 0.81 + i * 0.013, -0.417], [0.25, 0, 0]));
    }
    B.add(new THREE.BoxGeometry(0.36, 0.003, 0.003), black, mat([-0.42, 0.7, -0.452]));          // グローブボックス
    B.add(new THREE.BoxGeometry(0.06, 0.012, 0.012), trim, mat([-0.42, 0.68, -0.452]));

    // ---------------- センタースタック ----------------
    B.add(extrudeZY([[-0.47, 0.88], [-0.415, 0.875], [-0.395, 0.42], [-0.5, 0.38], [-0.6, 0.5]], -0.135, 0.135, 0.004), dash);
    const stackZ = (y: number) => -0.415 + ((0.875 - y) / 0.455) * 0.02 + 0.006;
    // 3連メーター (ブースト / 油温 / 電圧) — 運転席側へ向ける
    const pod = new THREE.Group();
    pod.position.set(0.0, 0.815, stackZ(0.815) + 0.01); pod.rotation.set(-0.05, 0.28, 0, 'YXZ');
    pod.updateMatrix();
    this.group.add(pod);
    B.add(rbox(0.25, 0.08, 0.05, 0.015), trimDark, pod.matrix.clone().multiply(mat([0, 0, -0.015])));
    const podSpecs: [string, string, number, (v: number) => string, number][] = [
      ['BOOST', 'x100kPa', 2, (v) => (v - 1).toFixed(0), 1.4], ['OIL', '°C', 150, (v) => String(v), 120], ['VOLT', 'V', 18, (v) => String(v), 16],
    ];
    podSpecs.forEach(([title, sub, max, label, red], i) => {
      const S = 256, { c, ctx } = makeCanvas(S, S);
      const spec: DialSpec = { cx: 128, cy: 128, r: 120, start: Math.PI * 0.75, sweep: Math.PI * 1.5, max };
      drawDial(ctx, spec, { major: title === 'BOOST' ? 1 : max / 3, minor: max / (title === 'BOOST' ? 8 : 6), label, red, title, sub, font: 30 });
      const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
      const g = new THREE.Group(); g.position.set(-0.078 + i * 0.078, 0, 0.012); pod.add(g);
      g.add(new THREE.Mesh(new THREE.CircleGeometry(0.031, 32), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false })));
      g.add(new THREE.Mesh(new THREE.TorusGeometry(0.032, 0.004, 8, 32), metal));
      this.needles[title] = new Needle(g, spec, S, S, 0.062, 0.062, 0xff7a2a);
    });
    for (const x of [-0.065, 0.065]) {                                                          // センターベント
      B.add(rbox(0.115, 0.055, 0.03, 0.008), trimDark, mat([x, 0.735, stackZ(0.735) - 0.008]));
      for (let i = 0; i < 4; i++) B.add(new THREE.BoxGeometry(0.1, 0.004, 0.02), trim, mat([x, 0.716 + i * 0.012, stackZ(0.735) + 0.004], [0.2, 0, 0]));
    }
    B.add(rbox(0.03, 0.02, 0.012, 0.004), M({ color: 0xa01a14, roughness: 0.5 }), mat([0, 0.697, stackZ(0.697) + 0.004]));  // ハザード
    // オーディオ (1DIN) + LCD
    const faceTex = (w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void) => {
      const { c, ctx } = makeCanvas(w, h); draw(ctx);
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
    };
    const radioTex = faceTex(512, 128, (ctx) => {
      ctx.fillStyle = '#121315'; ctx.fillRect(0, 0, 512, 128);
      ctx.fillStyle = '#1d1f22'; ctx.fillRect(6, 6, 500, 116);
      for (const x of [52, 460]) { ctx.fillStyle = '#2b2d31'; ctx.beginPath(); ctx.arc(x, 64, 34, 0, 7); ctx.fill(); ctx.strokeStyle = '#555'; ctx.lineWidth = 3; ctx.stroke(); }
      for (let i = 0; i < 6; i++) { ctx.fillStyle = '#2a2c30'; ctx.fillRect(120 + i * 46, 96, 40, 18); ctx.fillStyle = '#888'; ctx.font = '12px Arial'; ctx.fillText(String(i + 1), 136 + i * 46, 110); }
    });
    const radio = new THREE.Mesh(new THREE.PlaneGeometry(0.18, 0.045), new THREE.MeshStandardMaterial({ map: radioTex, roughness: 0.5 }));
    radio.position.set(0, 0.64, stackZ(0.64) + 0.001); this.group.add(radio);
    B.add(new THREE.BoxGeometry(0.19, 0.052, 0.02), trimDark, mat([0, 0.64, stackZ(0.64) - 0.011]));
    this.lcdTex = new THREE.CanvasTexture(this.lcd.c); this.lcdTex.colorSpace = THREE.SRGBColorSpace;
    const lcd = new THREE.Mesh(new THREE.PlaneGeometry(0.09, 0.0225), new THREE.MeshBasicMaterial({ map: this.lcdTex, toneMapped: false }));
    lcd.position.set(0.004, 0.646, stackZ(0.646) + 0.002); this.group.add(lcd);
    // オートエアコン
    const climTex = faceTex(512, 160, (ctx) => {
      ctx.fillStyle = '#18191b'; ctx.fillRect(0, 0, 512, 160);
      ctx.fillStyle = '#0c1a12'; ctx.fillRect(196, 30, 120, 60);
      ctx.fillStyle = '#7dffb0'; ctx.font = 'bold 40px monospace'; ctx.textAlign = 'center'; ctx.fillText('25.0', 256, 76);
      ['AUTO', 'OFF', 'A/C', 'REC', 'FRESH', 'DEF'].forEach((l, i) => {
        const x = i < 3 ? 30 + i * 52 : 340 + (i - 3) * 52;
        ctx.fillStyle = '#2b2d31'; ctx.fillRect(x, 40, 46, 40);
        ctx.fillStyle = '#b8c0c8'; ctx.font = '13px Arial'; ctx.fillText(l, x + 23, 66);
      });
      ctx.fillStyle = '#2b2d31'; for (let i = 0; i < 4; i++) ctx.fillRect(140 + i * 60, 108, 52, 30);
    });
    const clim = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.0625), new THREE.MeshStandardMaterial({ map: climTex, roughness: 0.5 }));
    clim.position.set(0, 0.555, stackZ(0.555) + 0.001); this.group.add(clim);
    B.add(rbox(0.16, 0.05, 0.02, 0.006), trim, mat([0, 0.47, stackZ(0.47)]));                  // 小物入れ

    // ---------------- センターコンソール・シフト・サイドブレーキ ----------------
    B.add(extrudeZY([[-0.5, 0.38], [-0.4, 0.43], [0.15, 0.45], [0.55, 0.47], [0.6, 0.3], [-0.5, 0.3]], -0.13, 0.13, 0.006), dash);
    B.add(rbox(0.2, 0.06, 0.32, 0.02), leather, mat([0, 0.5, 0.44]));                           // アームレスト
    B.add(new THREE.CylinderGeometry(0.06, 0.07, 0.03, 20), leather, mat([SHIFT_PIVOT.x, 0.437, SHIFT_PIVOT.z]));
    B.add(new THREE.TorusGeometry(0.068, 0.006, 8, 24), metal, mat([SHIFT_PIVOT.x, 0.45, SHIFT_PIVOT.z], [Math.PI / 2, 0, 0]));
    this.shifter.position.copy(SHIFT_PIVOT);
    const boot = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.055, 0.07, 14, 1, true), leather); boot.position.y = 0.035; this.shifter.add(boot);
    const lever = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.01, SHIFT_LEN, 10), metal); lever.position.y = SHIFT_LEN / 2; this.shifter.add(lever);
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.024, 20, 14), leather); knob.position.y = SHIFT_LEN; knob.scale.set(1, 0.9, 1.1); this.shifter.add(knob);
    this.group.add(this.shifter);
    B.add(rbox(0.035, 0.03, 0.26, 0.012), leather, mat([0.04, 0.5, 0.2], [-0.25, 0, 0]));       // サイドブレーキ
    B.add(new THREE.CylinderGeometry(0.006, 0.006, 0.02, 8), metal, mat([0.04, 0.53, 0.08], [-0.25, 0, 0]));

    // ---------------- ステアリング ----------------
    this.wheelTilt.position.copy(WHEEL_POS);
    this.wheelTilt.rotation.x = -WHEEL_TILT;        // 法線 (+z) が運転者・やや上を向く
    this.group.add(this.wheelTilt);
    this.wheelTilt.add(this.wheelSpin);
    this.wheelSpin.add(new THREE.Mesh(new THREE.TorusGeometry(WHEEL_R, 0.0165, 14, 64), leather));
    for (const deg of [100, 135, 225, 260]) {                                                     // 4本スポーク
      const a = (deg * Math.PI) / 180;
      const sp = new THREE.Mesh(rbox(0.026, WHEEL_R - 0.05, 0.012, 0.005), trimDark);
      sp.position.set(Math.sin(a) * (WHEEL_R / 2 + 0.02), Math.cos(a) * (WHEEL_R / 2 + 0.02), -0.008);
      sp.rotation.z = -a; this.wheelSpin.add(sp);
    }
    const pad = new THREE.Mesh(rbox(0.135, 0.11, 0.045, 0.03, 4), leather); pad.position.set(0, -0.012, 0.01); this.wheelSpin.add(pad);
    const padTop = new THREE.Mesh(rbox(0.1, 0.07, 0.02, 0.015), trimDark); padTop.position.set(0, -0.008, 0.035); this.wheelSpin.add(padTop);
    const mark = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.022, 0.034), M({ color: 0x777b80, roughness: 0.4 })); mark.position.set(0, WHEEL_R, 0); this.wheelSpin.add(mark);
    this.wheelSpin.traverse((o) => { o.castShadow = true; });
    const col = new THREE.Group(); col.position.copy(WHEEL_POS); col.rotation.x = -WHEEL_TILT; this.group.add(col);
    const shroud = new THREE.Mesh(rbox(0.13, 0.1, 0.26, 0.03), dash); shroud.position.set(0, -0.025, -0.17); col.add(shroud);
    for (const s of [-1, 1]) { const st = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.007, 0.14, 8), trimDark); st.rotation.z = (s * Math.PI) / 2; st.position.set(s * 0.1, -0.005, -0.1); col.add(st); }

    // ---------------- メーター (4眼: 速度 / タコ / 燃料・水温) ----------------
    const CW = 1024, CH = 320, PW = 0.4, PH = 0.125;
    const { c: cc, ctx: cctx } = makeCanvas(CW, CH);
    cctx.fillStyle = '#050506'; cctx.fillRect(0, 0, CW, CH);
    const speedo: DialSpec = { cx: 250, cy: 172, r: 140, start: Math.PI * 0.75, sweep: Math.PI * 1.5, max: 280 };
    const tacho: DialSpec = { cx: 540, cy: 160, r: 155, start: Math.PI * 0.75, sweep: Math.PI * 1.5, max: 9000 };
    const fuel: DialSpec = { cx: 820, cy: 98, r: 72, start: Math.PI * 0.8, sweep: Math.PI * 0.6, max: 1 };
    const temp: DialSpec = { cx: 820, cy: 236, r: 72, start: Math.PI * 0.8, sweep: Math.PI * 0.6, max: 1 };
    drawDial(cctx, speedo, { major: 20, minor: 10, label: (v) => (v % 40 === 0 ? String(v) : ''), title: 'km/h', font: 26 });
    drawDial(cctx, tacho, { major: 1000, minor: 250, label: (v) => String(v / 1000), red: 8000, title: 'x1000r/min', font: 32 });
    drawDial(cctx, fuel, { major: 0.5, minor: 0.25, label: (v) => (v === 0 ? 'E' : v === 1 ? 'F' : ''), title: 'FUEL', font: 22 });
    drawDial(cctx, temp, { major: 0.5, minor: 0.25, label: (v) => (v === 0 ? 'C' : v === 1 ? 'H' : ''), title: 'TEMP', font: 22 });
    ['#3a1410', '#3a2a08', '#0a2a14', '#0a1a3a', '#3a1410'].forEach((c2, i) => { cctx.fillStyle = c2; cctx.fillRect(70 + i * 22, 20, 16, 10); });  // 警告灯(消灯)
    const ctex = new THREE.CanvasTexture(cc); ctex.colorSpace = THREE.SRGBColorSpace; ctex.anisotropy = 8;
    const cluster = new THREE.Group();
    cluster.position.set(DX, 0.815, -0.548);
    cluster.rotation.x = -Math.atan2(EYE.y - 0.815, EYE.z + 0.548);
    this.group.add(cluster);
    cluster.add(new THREE.Mesh(new THREE.PlaneGeometry(PW, PH), new THREE.MeshBasicMaterial({ map: ctex, toneMapped: false })));
    const cover = new THREE.Mesh(new THREE.PlaneGeometry(PW, PH), glass); cover.position.z = 0.012; cluster.add(cover);
    this.needles.speed = new Needle(cluster, speedo, CW, CH, PW, PH);
    this.needles.tach = new Needle(cluster, tacho, CW, CH, PW, PH);
    this.needles.fuel = new Needle(cluster, fuel, CW, CH, PW, PH);
    this.needles.temp = new Needle(cluster, temp, CW, CH, PW, PH);
    this.needles.fuel.set(0.72); this.needles.temp.set(0.45);

    // ---------------- ペダル ----------------
    const pedalDefs: ['clutch' | 'brake' | 'gas', number, number][] = [['clutch', 0.2, 0.07], ['brake', 0.37, 0.08], ['gas', 0.5, 0.045]];
    for (const [k, x, w] of pedalDefs) {
      const p = this.pedals[k];
      p.position.set(x, 0.56, PEDAL_Z); this.group.add(p);
      const armP = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.3, 0.014), metal); armP.position.set(0, -0.15, 0.03); armP.rotation.x = -0.2; p.add(armP);
      const padP = new THREE.Mesh(rbox(w, k === 'gas' ? 0.11 : 0.065, 0.014, 0.006), rubber); padP.position.set(0, -0.3, 0.07); padP.rotation.x = -0.35; p.add(padP);
    }
    B.add(rbox(0.08, 0.16, 0.02, 0.008), rubber, mat([0.07, 0.3, PEDAL_Z + 0.08], [-0.7, 0, 0]));       // フットレスト

    // ---------------- シート ----------------
    const seat = (x: number) => {
      B.add(rbox(0.5, 0.1, 0.5, 0.04), fabric, mat([x, 0.31, -0.02], [0.08, 0, 0]));
      for (const s of [-1, 1]) B.add(rbox(0.08, 0.1, 0.46, 0.035), bolster, mat([x + s * 0.23, 0.36, -0.02], [0.08, 0, 0]));
      const back = mat([x, 0.33, 0.25], [0.38, 0, 0]);
      B.add(rbox(0.46, 0.6, 0.1, 0.04), fabric, back.clone().multiply(mat([0, 0.33, 0.04])));
      for (const s of [-1, 1]) B.add(rbox(0.09, 0.55, 0.17, 0.04), bolster, back.clone().multiply(mat([s * 0.235, 0.31, 0.0], [0, -s * 0.18, 0])));
      B.add(rbox(0.27, 0.2, 0.1, 0.04), bolster, back.clone().multiply(mat([0, 0.8, 0.05])));
      for (const s of [-1, 1]) B.add(new THREE.CylinderGeometry(0.006, 0.006, 0.08, 8), metal, back.clone().multiply(mat([s * 0.07, 0.67, 0.05])));
      B.add(new THREE.BoxGeometry(0.42, 0.04, 0.42), trimDark, mat([x, 0.22, 0.0]));                // シートレール
    };
    seat(DX); seat(-DX);

    // ---------------- ドア ----------------
    for (const s of [-1, 1]) {
      const x0 = s * 0.73;
      B.add(extrudeZY([[-0.85, 0.2], [0.85, 0.2], [0.85, 0.93], [-0.8, 0.95]], Math.min(x0, x0 + s * 0.06), Math.max(x0, x0 + s * 0.06)), trim);
      B.add(rbox(0.07, 0.04, 1.5, 0.015), dash, mat([s * 0.71, 0.935, 0.02]));                 // 窓枠上面
      B.add(rbox(0.07, 0.045, 0.5, 0.02), leather, mat([s * 0.69, 0.6, 0.18]));               // アームレスト
      B.add(rbox(0.04, 0.03, 0.14, 0.01), trimDark, mat([s * 0.7, 0.66, -0.08]));             // ドアプル
      B.add(rbox(0.012, 0.02, 0.07, 0.006), metal, mat([s * 0.715, 0.78, -0.2]));              // インナーハンドル
      B.add(new THREE.CylinderGeometry(0.065, 0.065, 0.01, 24), black, mat([s * 0.715, 0.38, -0.5], [0, 0, Math.PI / 2])); // スピーカー
      B.add(rbox(0.05, 0.015, 0.09, 0.005), trimDark, mat([s * 0.69, 0.625, 0.0]));            // 窓スイッチ
      B.add(rbox(0.05, 0.1, 0.6, 0.01), trimDark, mat([s * 0.705, 0.32, 0.15]));               // ドアポケット
    }

    // ---------------- 側面の隙間を塞ぐ: キックパネル / サイドシル / リアクォーター ----------------
    for (const s of [-1, 1]) {
      const xa = s * 0.72, xb = s * 0.78, lo = Math.min(xa, xb), hi = Math.max(xa, xb);
      B.add(extrudeZY([[-0.84, 0.16], [-0.84, 0.9], [-0.98, 0.88], [-0.98, 0.72], [-0.86, 0.3], [-0.86, 0.16]], lo, hi), dash);  // キックパネル (前輪ハウスを避ける)
      B.add(rbox(0.1, 0.14, 1.88, 0.02), carpet, mat([s * 0.72, 0.22, 0.11]));                         // サイドシル
      B.add(extrudeZY([[0.84, 0.16], [1.04, 0.16], [1.04, 0.45], [1.2, 0.72], [1.75, 0.72], [1.75, 0.95], [0.84, 0.94]], s > 0 ? 0.68 : -0.78, s > 0 ? 0.78 : -0.68), trim);  // リアクォーター内張り
      B.add(rbox(0.06, 0.05, 0.5, 0.015), dash, mat([s * 0.68, 0.76, 1.22]));                         // 後席アームレスト
      {                                                                                                  // 後輪のホイールハウス (室内側の張り出し)
        const arc: [number, number][] = [];
        for (let k = 0; k <= 12; k++) { const a = Math.PI * (k / 12); arc.push([1.45 + Math.cos(a) * 0.41, 0.326 + Math.sin(a) * 0.41]); }
        B.add(extrudeZY([[1.86, 0.16], ...arc, [1.04, 0.16]], s > 0 ? 0.53 : -0.72, s > 0 ? 0.72 : -0.53, 0.01), trim);
      }
    }
    // ---------------- ピラー・天井 ----------------
    const pillar = (a: THREE.Vector3, b: THREE.Vector3, w: number, d: number, m: THREE.Material) => {
      const q = new THREE.Quaternion().setFromUnitVectors(UP, b.clone().sub(a).normalize());
      B.add(rbox(w, a.distanceTo(b), d, 0.02), m, mat(a.clone().add(b).multiplyScalar(0.5), q));
    };
    for (const s of [-1, 1]) {
      pillar(v3(s * 0.69, 0.91, -0.79), v3(s * 0.6, 1.235, -0.1), 0.075, 0.09, dash);          // Aピラー
      pillar(v3(s * 0.69, 0.93, 0.88), v3(s * 0.6, 1.26, 0.9), 0.06, 0.12, headliner);          // Bピラー
      // Cピラー内側は車体 (carbody) の裏面を内張り色で描いている
      B.add(rbox(0.012, 0.05, 0.03, 0.006), metal, mat([s * 0.64, 1.2, 0.9]));                   // ベルトアンカー
      B.add(rbox(0.32, 0.015, 0.16, 0.008), headliner, mat([s * 0.33, 1.248, 0.0]));              // サンバイザー
    }
    B.add(rbox(1.16, 0.04, 0.08, 0.015), dash, mat([0, 1.235, -0.1]));                             // フロントヘッダ
    B.add(extrudeZY([[-0.06, 1.25], [1.0, 1.265], [1.05, 1.285], [-0.06, 1.28]], -0.64, 0.64), headliner);
    B.add(rbox(0.16, 0.012, 0.08, 0.005), M({ color: 0xd8d6cf, roughness: 0.6 }), mat([0, 1.274, 0.55]));  // ルームランプ
    B.add(rbox(0.12, 0.02, 0.025, 0.008), trimDark, mat([-0.6, 1.2, 0.2], [0, 0, 0.5]));          // アシストグリップ

    // ---------------- 後席・リア ----------------
    B.add(rbox(1.1, 0.1, 0.42, 0.04), fabric, mat([0, 0.36, 1.2]));
    for (const x of [-0.3, 0.3]) B.add(rbox(0.46, 0.55, 0.12, 0.05), fabric, mat([x, 0.66, 1.45], [0.32, 0, 0]));
    B.add(new THREE.BoxGeometry(1.3, 0.03, 0.3), carpet, mat([0, 0.95, 1.7]));                     // パッケージトレイ
    for (const x of [-0.42, 0.42]) B.add(new THREE.CylinderGeometry(0.07, 0.07, 0.01, 20), black, mat([x, 0.968, 1.72]));
    B.add(new THREE.BoxGeometry(1.4, 0.75, 0.04), trim, mat([0, 0.58, 1.6]));

    // 外装 (ボンネット・フェンダー・ミラー等) は carbody.ts

    // ---------------- ガラス ----------------
    const addGlass = (pts: THREE.Vector3[]) => {
      const g = new THREE.BufferGeometry().setFromPoints([pts[0], pts[1], pts[2], pts[0], pts[2], pts[3]]);
      g.computeVertexNormals();
      const m = new THREE.Mesh(g, glass); m.renderOrder = 5; this.group.add(m);
    };
    addGlass([v3(-0.66, 0.92, -0.8), v3(0.66, 0.92, -0.8), v3(0.58, 1.24, -0.12), v3(-0.58, 1.24, -0.12)]);
    for (const s of [-1, 1]) addGlass([v3(s * 0.74, 0.95, -0.76), v3(s * 0.74, 0.95, 0.86), v3(s * 0.63, 1.25, 0.86), v3(s * 0.62, 1.22, -0.12)]);
    addGlass([v3(-0.56, 1.25, 1.05), v3(0.56, 1.25, 1.05), v3(0.6, 0.97, 1.7), v3(-0.6, 0.97, 1.7)]);
    for (const s of [-1, 1]) addGlass([v3(s * 0.73, 0.96, 0.92), v3(s * 0.71, 0.97, 1.5), v3(s * 0.6, 1.26, 1.06), v3(s * 0.63, 1.27, 0.92)]);  // リアクォーターガラス

    // ---------------- ルームミラー ----------------
    const mir = this.mirrorAssembly;
    mir.position.set(0.0, 1.17, -0.28);
    {
      // 目→鏡の視線が真後ろ (リアガラス中央) へ反射するよう、法線を二等分線に合わせる
      const n = EYE.clone().sub(mir.position).normalize().add(v3(0, -0.02, 1).normalize()).normalize();
      mir.quaternion.setFromRotationMatrix(new THREE.Matrix4().lookAt(mir.position.clone().add(n), mir.position, UP));
    }
    const housing = new THREE.Mesh(rbox(0.27, 0.085, 0.035, 0.02), black); housing.position.z = -0.005; mir.add(housing);
    mirrorTex.wrapS = THREE.RepeatWrapping; mirrorTex.repeat.x = -1; mirrorTex.offset.x = 1;
    this.mirror = new THREE.Mesh(new THREE.PlaneGeometry(MIRROR_W, MIRROR_H), new THREE.MeshBasicMaterial({ map: mirrorTex, color: 0xd0d0d0 }));
    this.mirror.position.z = 0.0135; mir.add(this.mirror);
    this.group.add(mir);
    mir.updateMatrix();
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.08, 8), black); stem.position.set(0, 0.05, -0.025); stem.scale.y = 0.7; mir.add(stem);   // 鏡の裏から上 (ヘッダ) へ
    this.mirrorCenter.set(0, 0, 0.0135).applyMatrix4(mir.matrix);
    this.mirrorRight.set(1, 0, 0).applyQuaternion(mir.quaternion);
    this.mirrorUp.set(0, 1, 0).applyQuaternion(mir.quaternion);
    this.mirrorNormal.set(0, 0, 1).applyQuaternion(mir.quaternion);

    // ---------------- ドライバー (胴体・ベルト) ----------------
    B.add(rbox(0.38, 0.5, 0.21, 0.08, 3), jacket, mat([DX, 0.62, 0.235], [0.38, 0, 0]));
    B.add(rbox(0.34, 0.14, 0.2, 0.06, 3), jeans, mat([DX, 0.42, 0.16], [0.1, 0, 0]));
    {
      // 3点式ベルト: 右肩 (Bピラー側) → 胸の前 → 左腰、腰ベルト
      const a = v3(DX + 0.17, 0.87, 0.27), b = v3(DX - 0.15, 0.45, 0.06);
      const mid = a.clone().lerp(b, 0.5).add(v3(0, 0, -0.07));
      const strap = (p: THREE.Vector3, q: THREE.Vector3, w = 0.048) =>
        B.add(new THREE.BoxGeometry(w, p.distanceTo(q), 0.004), belt, mat(p.clone().lerp(q, 0.5), new THREE.Quaternion().setFromUnitVectors(UP, q.clone().sub(p).normalize())));
      strap(a, mid); strap(mid, b);
      strap(v3(DX - 0.17, 0.46, 0.04), v3(DX + 0.2, 0.47, 0.08));
      strap(a, v3(0.63, 1.18, 0.88));
      B.add(rbox(0.05, 0.03, 0.012, 0.005), metal, mat(b));
    }

    // 腕・脚 (動的) と手・靴
    const limbMesh = (rRoot: number, rTip: number, m: THREE.Material) => {
      const g = new THREE.Mesh(new THREE.CylinderGeometry(rTip, rRoot, 1, 14, 1), m);
      g.castShadow = true; this.group.add(g); return g;
    };
    const jointMesh = (r: number, m: THREE.Material) => { const j = new THREE.Mesh(new THREE.SphereGeometry(r, 14, 10), m); j.castShadow = true; this.group.add(j); return j; };
    const mkArm = (): Limb => ({ upper: limbMesh(0.05, 0.042, jacket), lower: limbMesh(0.042, 0.033, jacket), j0: jointMesh(0.054, jacket), j1: jointMesh(0.043, jacket), j2: jointMesh(0.031, glove) });
    const mkLeg = (): Limb => ({ upper: limbMesh(0.075, 0.055, jeans), lower: limbMesh(0.052, 0.04, jeans), j0: jointMesh(0.075, jeans), j1: jointMesh(0.056, jeans), j2: jointMesh(0.04, jeans) });
    this.arm = { L: mkArm(), R: mkArm() };
    this.leg = { L: mkLeg(), R: mkLeg() };
    for (const side of ['L', 'R'] as const) {
      const h = this.hand[side];
      // グローブをはめた手。原点 = 握っている棒 (リム) の断面中心
      //   x: 棒の向き (左手は +x、右手は -x が人差し指側)  y: 手の甲の向き  z: 手首の向き
      const sI = side === 'L' ? 1 : -1;
      const part = (g: THREE.BufferGeometry, x: number, y: number, z: number) => { const m = new THREE.Mesh(g, glove); m.position.set(x, y, z); h.add(m); return m; };
      part(rbox(0.084, 0.03, 0.1, 0.014, 3), 0, 0.032, 0.05);                                   // 手の甲〜手のひら
      [0.031, 0.0105, -0.0095, -0.029].forEach((fx, i) => {                                           // 指: 棒を包むように曲げる
        const f = new THREE.TorusGeometry(0.0275, i === 3 ? 0.0095 : 0.0107, 7, 12, (190 * Math.PI) / 180);
        f.rotateZ((-100 * Math.PI) / 180).rotateY(Math.PI / 2);
        part(f, sI * fx, 0, 0);
        part(new THREE.SphereGeometry(0.0105, 10, 8), sI * fx, 0.03, 0.004);                    // 拳の山
        part(new THREE.SphereGeometry(i === 3 ? 0.0095 : 0.0107, 8, 6), sI * fx, -0.0271, 0.0048);   // 指先 (筒の端をふさぐ)
      });
      {                                                                                         // 親指
        const A = v3(sI * 0.04, 0.014, 0.072), Bp = v3(sI * 0.05, -0.026, 0.012);
        const th = part(new THREE.CapsuleGeometry(0.0105, A.distanceTo(Bp), 4, 8), 0, 0, 0);
        th.position.copy(A).lerp(Bp, 0.5); th.quaternion.setFromUnitVectors(UP, Bp.clone().sub(A).normalize());
      }
      part(new THREE.CylinderGeometry(0.034, 0.036, 0.035, 14).rotateX(Math.PI / 2), 0, 0.022, 0.1);   // 袖口
      h.traverse((o) => { o.castShadow = true; });
      this.group.add(h);
      const sole = new THREE.Mesh(rbox(0.1, 0.07, 0.27, 0.03), shoeM); sole.position.set(0, 0, -0.08); this.shoe[side].add(sole);
      this.group.add(this.shoe[side]);
    }

    {
      // 頭・首 (目の位置 EYE が顔の前面に来る)
      const hc = EYE.clone().add(v3(0, 0.035, 0.07));
      const ell = (rx: number, ry: number, rz: number, m: THREE.Material, p: THREE.Vector3, cap = 1) => {
        const g = new THREE.SphereGeometry(1, 22, 16, 0, Math.PI * 2, 0, Math.PI * cap).scale(rx, ry, rz);
        const o = new THREE.Mesh(g, m); o.position.copy(p); o.castShadow = true; this.head.add(o); return o;
      };
      ell(0.077, 0.104, 0.097, skin, hc);
      ell(0.082, 0.1, 0.103, M({ color: 0x1b1612, roughness: 0.9 }), hc.clone().add(v3(0, 0.014, 0.008)), 0.56);   // 髪
      const shades = new THREE.Mesh(rbox(0.15, 0.032, 0.02, 0.008), M({ color: 0x050506, roughness: 0.1, metalness: 0.5 }));
      shades.position.copy(EYE).add(v3(0, 0.004, -0.028)); this.head.add(shades);
      const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.058, 0.16, 14), skin);
      neck.position.set(DX, 0.95, 0.33); neck.rotation.x = 0.12; neck.castShadow = true; this.head.add(neck);
      this.group.add(this.head);
    }

    B.build(this.group);
    // 一緒に動く部品 (手・ハンドル・頭) は 材質ごとに 1 つのメッシュへ (C8: 描画命令 約 40 回減)
    for (const g of [this.hand.L, this.hand.R, this.wheelSpin, this.head, this.shifter]) mergeChildren(g);
    // 運転手の 部品 (車外視点で 車体が 内装を 持つときも 残す)。胴体・ベルトは 材質ごとの まとめに 入っているので 材質で 見分ける
    const driverMats = new Set<THREE.Material>([jacket, jeans, glove, skin, belt, shoeM]);
    const keep = new Set<THREE.Object3D>([this.head, this.hand.L, this.hand.R, this.shoe.L, this.shoe.R, this.wheelTilt]);
    this.interiorParts = this.group.children.filter((o) => !keep.has(o) && !((o as THREE.Mesh).isMesh && driverMats.has((o as THREE.Mesh).material as THREE.Material)));
    this.drawInfo(['FREE DRIVE', ''], true);
  }

  setExteriorView(v: boolean) { for (const o of this.interiorParts) o.visible = !v; }

  /** 車内の見やすさ用の弱い自己発光 (影の中の環境光の代わり) */
  setLight(k: number) { for (const m of this.mats) { m.emissive.copy(m.color); m.emissiveIntensity = k; } }

  setEnvMap(tex: THREE.Texture | null) {
    for (const m of this.envMats) { m.envMap = tex; m.envMapIntensity = m.transparent ? 1.5 : 0.9; m.needsUpdate = true; }
  }

  // ---------------- 毎フレーム ----------------

  /**
   * 手の向きを決める。x = 握る棒の向き (固定)、z = 手首側を前腕の向きにそろえる。
   * 手首が前腕とまっすぐつながるので、関節がねじれたり折れたりして見えない。
   * 肘の位置は手首の位置で決まり、手首の位置は手の向きで決まるので 2 回反復する。
   */
  private aimHand(out: Pose, x: THREE.Vector3, shoulder: THREE.Vector3, pole: THREE.Vector3) {
    const z = shoulder.clone().sub(out.p), y = new THREE.Vector3();
    const elbow = new THREE.Vector3(), end = new THREE.Vector3(), wrist = new THREE.Vector3();
    for (let it = 0; it < 3; it++) {
      z.addScaledVector(x, -z.dot(x)).normalize();
      y.crossVectors(z, x);
      wrist.copy(out.p).addScaledVector(z, WRIST_D).addScaledVector(y, 0.022);
      solveIK(shoulder, wrist, UPPER_ARM, FOREARM, pole, elbow, end);
      z.copy(elbow).sub(out.p);
    }
    z.addScaledVector(x, -z.dot(x)).normalize();
    y.crossVectors(z, x);
    out.q.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
  }

  /** ハンドルを握る手。θ = 時計の角度 (12時=0、運転者から見て時計回り正) */
  private gripWheel(theta: number, shoulder: THREE.Vector3, pole: THREE.Vector3, out: Pose) {
    const q = this.wheelTilt.quaternion, sn = Math.sin(theta), cs = Math.cos(theta);
    out.p.set(sn * WHEEL_R, cs * WHEEL_R, 0).applyQuaternion(q).add(WHEEL_POS);
    this.aimHand(out, v3(cs, -sn, 0).applyQuaternion(q), shoulder, pole);   // x = 時計回りの接線
  }

  /** シフトノブを上から握る手 */
  private gripKnob(knob: THREE.Vector3, shoulder: THREE.Vector3, pole: THREE.Vector3, out: Pose) {
    out.p.copy(knob);
    const x = UP.clone().cross(shoulder.clone().sub(knob)).normalize();
    this.aimHand(out, x, shoulder, pole);
  }

  update(s: CockpitState) {
    const dt = s.dt;
    this.wheelSpin.rotation.z = -s.wheelAngle;

    // 計器
    this.needles.speed.set(s.kmh);
    this.needles.tach.set(s.rpm);
    // ブースト計: 全開で +0.85bar、アクセルを戻した回転中は負圧 (-0.6bar 付近)
    const vac = (1 - s.throttle) * clamp(s.rpm / 3000, 0, 1) * 0.6;
    this.needles.BOOST.set(1 + 0.85 * s.boost - vac * (1 - s.boost));
    this.oilTemp += (70 + (s.rpm / 8000) * 40 - this.oilTemp) * Math.min(1, dt * 0.05);
    this.needles.OIL.set(this.oilTemp);
    this.needles.VOLT.set(13.8 + Math.sin(performance.now() * 0.0007) * 0.1);

    // シフト: ギアが変わったら左手でシフト (0.55秒)
    if (s.gear !== this.shiftTo) {
      this.shiftFrom = this.shiftTo;
      this.shiftTo = s.gear;
      this.shiftAnim = 0;
    }
    if (this.shiftAnim < 1) this.shiftAnim = Math.min(1, this.shiftAnim + dt / 0.55);
    const clutch = this.shiftAnim < 1 ? Math.sin(Math.PI * clamp((this.shiftAnim - 0.05) / 0.8, 0, 1)) : 0;
    this.pedals.gas.rotation.x = s.throttle * 0.28;
    this.pedals.brake.rotation.x = s.brake * 0.2;
    this.pedals.clutch.rotation.x = clutch * 0.32;
    const gate = (g: number): [number, number] => {
      // [列, 行] 列: -1=1/2速, 0=3/4速(N), 1=5/R   行: -1=前, 1=後ろ
      const t: Record<string, [number, number]> = { '1': [-1, -1], '2': [-1, 1], '3': [0, -1], '4': [0, 1], '5': [1, -1], '-1': [1, 1], '0': [0, 0] };
      return t[String(g)] ?? [0, 0];
    };
    const [c0, r0] = gate(this.shiftFrom), [c1, r1] = gate(this.shiftTo);
    const k = clamp((this.shiftAnim - 0.3) / 0.3, 0, 1);      // ノブが動く区間
    const row = k < 0.5 ? r0 * (1 - k * 2) : r1 * ((k - 0.5) * 2);   // 一度ニュートラルを通る
    const colv = k < 0.5 ? c0 + (c1 - c0) * 0 : c1;
    this.shifter.rotation.set(row * 0.22, 0, -colv * 0.2);
    this.shifter.updateMatrix();

    // ---- 腕 ----
    const shift = s.headX * 0.6;
    const SL = SHOULDER_L.clone().setX(SHOULDER_L.x + shift), SR = SHOULDER_R.clone().setX(SHOULDER_R.x + shift);
    const poleR = v3(0.5, -1, 0.1).normalize(), poleL = v3(-0.5, -1, 0.1).normalize();   // 肘は下・外へ
    // 10時10分。12時を越えて回す分は手がリム上を滑る (持ち替えの代わり。腕が伸び切らない範囲)
    const deg = (s.wheelAngle * 180) / Math.PI;
    const poseR: Pose = { p: new THREE.Vector3(), q: new THREE.Quaternion() };
    const poseL: Pose = { p: new THREE.Vector3(), q: new THREE.Quaternion() };
    this.gripWheel((clamp(60 + deg, -15, 150) * Math.PI) / 180, SR, poleR, poseR);
    this.gripWheel((clamp(-60 + deg, -150, 15) * Math.PI) / 180, SL, poleL, poseL);
    const reach = this.shiftAnim < 1 ? Math.sin(Math.PI * clamp(this.shiftAnim / 0.95, 0, 1)) : 0;
    if (reach > 0) {
      const knob: Pose = { p: new THREE.Vector3(), q: new THREE.Quaternion() };
      this.gripKnob(v3(0, SHIFT_LEN, 0).applyMatrix4(this.shifter.matrix), SL, poleL, knob);
      const e = reach * reach * (3 - 2 * reach);
      poseL.p.lerp(knob.p, e);
      poseL.q.slerp(knob.q, e);
      poseL.p.y += Math.sin(Math.PI * e) * 0.04;        // ハンドルとノブの間は少し持ち上げて移動
    }
    this.placeHand('R', poseR, SR, poleR);
    this.placeHand('L', poseL, SL, poleL);

    // ---- 脚 ----
    const wantBrake = s.brake > 0.05 && s.brake >= s.throttle ? 1 : 0;
    this.footOnBrake += clamp(wantBrake - this.footOnBrake, -dt * 6, dt * 6);
    const padPos = (p: THREE.Group) => {
      const a = p.rotation.x;
      return v3(p.position.x, p.position.y - 0.3 * Math.cos(a) - 0.07 * Math.sin(a) + 0.05, p.position.z + 0.07 * Math.cos(a) - 0.3 * Math.sin(a) + 0.03);
    };
    const fb = this.footOnBrake;
    const rFoot = padPos(this.pedals.gas).lerp(padPos(this.pedals.brake), fb);
    rFoot.y += Math.sin(Math.PI * fb) * 0.05;
    const lFoot = clutch > 0.01 ? padPos(this.pedals.clutch) : v3(0.08, 0.34, PEDAL_Z + 0.11);
    this.placeLeg('R', HIP_R, rFoot);
    this.placeLeg('L', HIP_L, lFoot);
  }

  private placeHand(side: 'L' | 'R', pose: Pose, shoulder: THREE.Vector3, pole: THREE.Vector3) {
    const h = this.hand[side];
    h.position.copy(pose.p); h.quaternion.copy(pose.q);
    const wrist = v3(0, 0.022, WRIST_D).applyQuaternion(pose.q).add(pose.p);
    const elbow = new THREE.Vector3(), end = new THREE.Vector3();
    solveIK(shoulder, wrist, UPPER_ARM, FOREARM, pole, elbow, end);
    const a = this.arm[side];
    placeSegment(a.upper, shoulder, elbow);
    placeSegment(a.lower, elbow, end);
    a.j0.position.copy(shoulder); a.j1.position.copy(elbow); a.j2.position.copy(end);
  }

  private placeLeg(side: 'L' | 'R', hip: THREE.Vector3, foot: THREE.Vector3) {
    const ankle = foot.clone().add(v3(0, 0.07, 0.09));
    const knee = new THREE.Vector3(), end = new THREE.Vector3();
    solveIK(hip, ankle, THIGH, SHIN, v3(side === 'R' ? 0.15 : -0.15, 1, -0.6).normalize(), knee, end);
    const l = this.leg[side];
    placeSegment(l.upper, hip, knee);
    placeSegment(l.lower, knee, end);
    l.j0.position.copy(hip); l.j1.position.copy(knee); l.j2.position.copy(end);
    this.shoe[side].position.copy(end).add(v3(0, -0.05, 0));
    this.shoe[side].rotation.set(-0.55, 0, 0);
  }

  /** オーディオの LCD に表示 (アンバーのドット表示風) */
  drawInfo(lines: string[], force = false) {
    const key = lines.join('|');
    if (!force && key === this.lastInfo) return;
    this.lastInfo = key;
    const { ctx } = this.lcd;
    ctx.fillStyle = '#100804'; ctx.fillRect(0, 0, 256, 64);
    ctx.fillStyle = '#ffae3c'; ctx.textBaseline = 'middle';
    ctx.font = 'bold 15px monospace'; ctx.textAlign = 'left'; ctx.fillText(lines[0] ?? '', 8, 16);
    ctx.font = 'bold 26px monospace'; ctx.textAlign = 'right'; ctx.fillText(lines.slice(1).join(' '), 248, 44);
    this.lcdTex.needsUpdate = true;
  }
}
