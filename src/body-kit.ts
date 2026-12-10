/**
 * 外装の部品づくりの共通部分 (補間・断面のロフト・表面に沿った飾り・面の穴あけ・材質ごとの結合)。
 * 車ごとの形 (断面の数表) は makeProfile に渡す。carbody.ts (R33) と carbody-avent.ts (アヴェンタドール) が使う。
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

export type V2 = [number, number];
export const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** 車体の外装クラスの共通の形 */
/** リトラクタブルヘッドライト: 開閉の指示と いまの開き具合 (0 = 閉 .. 1 = 開) */
export interface PopupLights {
  readonly open: boolean;
  readonly amount: number;
  /** 動いている途中 (このあいだは 次の指示を 受けつけない) */
  readonly moving: boolean;
  toggle(): void;
  /** ウィンク: 片目 (運転席側) だけ 一度 開いて閉じる (開いているときは 閉じて開く) */
  wink(): void;
  set(open: boolean, instant?: boolean): void;
}

export interface BodyLike {
  readonly group: THREE.Group;
  readonly wheels: THREE.Group;
  /** ボンネット後端 (= フロントガラス下端) の z。室内から ボンネットが見えるかの検査が使う */
  readonly cowlZ?: number;
  /** 開閉する前照灯 (リトラクタブルヘッドライト)。ない車は省略 */
  readonly popup?: PopupLights;
  /** 外から 見える 内装を 自前で 持つ (車外視点では 運転席の 内装 (cockpit) を 運転手だけに する) */
  readonly hasInterior?: boolean;
  setEnvMap(tex: THREE.Texture | null): void;
  setCockpitView(v: boolean): void;
  setLights(head: boolean, brake: number): void;
  update(dt: number, vf: number, delta: number): void;
}

// ---------------------------------------------------------------- 補間

/** 単調3次補間 (オーバーシュートしない) */
export function pchip(xs: number[], ys: number[]) {
  const n = xs.length, h: number[] = [], d: number[] = [], m: number[] = new Array(n);
  for (let i = 0; i < n - 1; i++) { h.push(xs[i + 1] - xs[i]); d.push((ys[i + 1] - ys[i]) / h[i]); }
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) m[i] = 0;
    else { const w1 = 2 * h[i] + h[i - 1], w2 = h[i] + 2 * h[i - 1]; m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]); }
  }
  return (x: number) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (x > xs[i + 1]) i++;
    const t = (x - xs[i]) / h[i], t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h[i] * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h[i] * m[i + 1];
  };
}
export function table(rows: number[][]) {
  const zs = rows.map((r) => r[0]);
  return rows[0].slice(1).map((_, k) => pchip(zs, rows.map((r) => r[k + 1])));
}

/** 求心 Catmull-Rom (p1→p2 区間, t=0..1) */
export function cr(p0: V2, p1: V2, p2: V2, p3: V2, t: number): V2 {
  const dt = (a: V2, b: V2) => Math.max(1e-5, Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])));
  const t0 = 0, t1 = t0 + dt(p0, p1), t2 = t1 + dt(p1, p2), t3 = t2 + dt(p2, p3);
  const tt = t1 + t * (t2 - t1);
  const L = (a: V2, b: V2, ta: number, tb: number): V2 => {
    const u = (tt - ta) / (tb - ta);
    return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
  };
  const A1 = L(p0, p1, t0, t1), A2 = L(p1, p2, t1, t2), A3 = L(p2, p3, t2, t3);
  const B1 = L(A1, A2, t0, t2), B2 = L(A2, A3, t1, t3);
  return L(B1, B2, t1, t2);
}

/** 制御点列をサンプリング。counts[k] = 区間 k の分割数。返り値は点列と各点が属する区間番号 */
export function sampleCurve(ctrl: V2[], counts: number[], closed: boolean, before?: V2, after?: V2) {
  const n = ctrl.length;
  const at = (i: number): V2 => (closed ? ctrl[(i + n) % n] : i < 0 ? before! : i >= n ? after! : ctrl[i]);
  const pts: V2[] = [], seg: number[] = [];
  const segs = closed ? n : n - 1;
  for (let k = 0; k < segs; k++) {
    for (let i = 0; i < counts[k]; i++) { pts.push(cr(at(k - 1), at(k), at(k + 1), at(k + 2), i / counts[k])); seg.push(k); }
  }
  pts.push(closed ? ctrl[0] : ctrl[n - 1]); seg.push(segs);
  return { pts, seg };
}

/** 車の形の数表 (LOWER: 下半身、CABIN: キャビン) から 断面・表面の点・デカールを作る関数群 */
export function makeProfile(LOWER: ((z: number) => number)[], CABIN: ((z: number) => number)[]) {
/** 下半身の右半分の制御点 P0(床下中央) .. P8(上面中央) */
function lowerCtrl(z: number): V2[] {
  const [yb, xr, xm, ym, xs, ysh, yt] = LOWER.map((f) => f(z));
  const p2y = yb + 0.07;
  return [
    [0, yb], [xr - 0.06, yb], [xr, p2y], [xm - 0.01, p2y + (ym - p2y) * 0.45], [xm, ym],
    [xs, ysh - 0.02], [xs - 0.04, ysh + 0.015], [xs - 0.13, yt - 0.025], [0, yt],
  ];
}
const mirror = (p: V2): V2 => [-p[0], p[1]];
const LOWER_COUNTS = [4, 3, 4, 3, 5, 3, 5, 30];    // 上面は細かく (ライト・グリルの開口をきれいに抜くため)
/** 下半身の閉じた断面 (P0 → 右側 → 上面 → 左側 → P0) */
function lowerRing(z: number, fine = 1, side = 1) {
  const P = lowerCtrl(z);
  const ctrl = [...P, ...P.slice(1, 8).reverse().map(mirror)];
  const lc = LOWER_COUNTS.map((c, i) => c * fine * (i < 7 ? side : 1));   // side: 側面の分割だけ増やす (アーチの縁をなめらかにする)
  const counts = [...lc, ...[...lc].reverse()];
  return sampleCurve(ctrl, counts, true);
}

/** キャビン断面の制御点 (右半分: G0=ベルトライン .. G5=ルーフ中央) */
function cabinCtrl(z: number) {
  const P = lowerCtrl(z);
  const [yr, xre, drop] = CABIN.map((f) => f(z));
  const G0 = P[6], G3: V2 = [xre, yr - drop];
  const hgt = G3[1] - G0[1];
  const bulge = 0.03 * hgt;    // サイドガラスの丸み (タンブルホーム)
  const G1: V2 = [G0[0] + (G3[0] - G0[0]) * 0.25 + bulge * 0.7, G0[1] + hgt * 0.25];
  const G2: V2 = [G0[0] + (G3[0] - G0[0]) * 0.65 + bulge, G0[1] + hgt * 0.65];
  const G4: V2 = [xre * 0.55, yr - drop * 0.22];
  return { G: [G0, G1, G2, G3, G4, [0, yr] as V2], P5: P[5] };
}
const CABIN_COUNTS = [2, 3, 3, 4, 5];   // 側面 8 行 + ルーフ 9 行
function cabinRing(z: number) {
  const { G, P5 } = cabinCtrl(z);
  const ctrl = [...G, ...G.slice(0, 5).reverse().map(mirror)];
  return sampleCurve(ctrl, [...CABIN_COUNTS, ...[...CABIN_COUNTS].reverse()], false, P5, mirror(P5));
}

// ---------------------------------------------------------------- 表面上の点 (デカール用)

/** 側面: 高さ y での右側面の x */
const fineCache = new Map<number, V2[]>();
function fineRing(z: number) {
  let r = fineCache.get(z);
  if (!r) { r = lowerRing(z, 3).pts; if (fineCache.size > 6000) fineCache.clear(); fineCache.set(z, r); }
  return r;
}
function sideX(z: number, y: number) {
  const pts = fineRing(z);
  const n = LOWER_COUNTS.reduce((a, b) => a + b, 0) * 3;
  for (let i = LOWER_COUNTS[0] * 3; i < n; i++) {
    const a = pts[i], b = pts[i + 1];
    if ((y - a[1]) * (y - b[1]) <= 0 && a[1] !== b[1]) return a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]);
  }
  return pts[n][0];
}
/** 上面: 位置 x での上面の高さ (ボンネット・トランク) */
function topY(z: number, x: number) {
  const pts = fineRing(z);
  const n = LOWER_COUNTS.reduce((a, b) => a + b, 0) * 3;
  for (let i = (LOWER_COUNTS[0] + LOWER_COUNTS[1] + LOWER_COUNTS[2] + LOWER_COUNTS[3] + LOWER_COUNTS[4]) * 3; i < n; i++) {
    const a = pts[i], b = pts[i + 1];
    if ((x - a[0]) * (x - b[0]) <= 0 && a[0] !== b[0]) return a[1] + ((x - a[0]) / (b[0] - a[0])) * (b[1] - a[1]);
  }
  return pts[n][1];
}
function sidePoint(z: number, y: number, off: number, out = new THREE.Vector3()) {
  const e = 0.004, x = sideX(z, y);
  const ax = (sideX(z, y + e) - sideX(z, y - e)) / (2 * e), bx = (sideX(z + e, y) - sideX(z - e, y)) / (2 * e);
  const n = v3(1, -ax, -bx).normalize();
  return { p: out.set(x, y, z).addScaledVector(n, off), n };
}
function topPoint(x: number, z: number, off: number, out = new THREE.Vector3()) {
  const e = 0.004, y = topY(z, x);
  const a = (topY(z, x + e) - topY(z, x - e)) / (2 * e), c = (topY(z + e, x) - topY(z - e, x)) / (2 * e);
  const n = v3(-a, 1, -c).normalize();
  return { p: out.set(x, y, z).addScaledVector(n, off), n };
}

/** 表面に沿った格子デカール。param(u,v) → 表面点。mask でセルを抜く */
function surfaceGrid(nu: number, nv: number, at: (u: number, v: number) => { p: THREE.Vector3 }, mask?: (u: number, v: number) => boolean) {
  const pos: number[] = [], idx: number[] = [];
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) { const { p } = at(i / nu, j / nv); pos.push(p.x, p.y, p.z); }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    if (mask && !mask((i + 0.5) / nu, (j + 0.5) / nv)) continue;
    const a = j * (nu + 1) + i, b = a + 1, c = a + nu + 2, d = a + nu + 1;
    idx.push(a, b, c, a, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
const sideDecal = (z0: number, z1: number, y0: number, y1: number, off: number, nu = 8, nv = 4, mask?: (z: number, y: number) => boolean) =>
  surfaceGrid(nu, nv, (u, v) => sidePoint(z1 - (z1 - z0) * u, y0 + (y1 - y0) * v, off), mask && ((u, v) => mask(z1 - (z1 - z0) * u, y0 + (y1 - y0) * v)));
// 上面は x を u、z を v に。右側面と同じ巻き方向 (法線が外向き) になるよう z を逆順に
const topDecal = (x0: number, x1: number, z0: number, z1: number, off: number, nu = 10, nv = 8, mask?: (x: number, z: number) => boolean) =>
  surfaceGrid(nu, nv, (u, v) => topPoint(x0 + (x1 - x0) * u, z1 - (z1 - z0) * v, off), mask && ((u, v) => mask(x0 + (x1 - x0) * u, z1 - (z1 - z0) * v)));

/** 表面に沿った細い帯 (見切り線・モール) */
function surfaceLine(pts: V2[], kind: 'side' | 'top', w: number, off: number) {
  const dense: V2[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.03));
    for (let k = 0; k < n; k++) dense.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  dense.push(pts[pts.length - 1]);
  const P = dense.map(([a, b]) => (kind === 'side' ? sidePoint(a, b, off) : topPoint(a, b, off)));
  const pos: number[] = [], idx: number[] = [];
  P.forEach(({ p, n }, i) => {
    const t = P[Math.min(i + 1, P.length - 1)].p.clone().sub(P[Math.max(i - 1, 0)].p).normalize();
    const s = n.clone().cross(t).normalize().multiplyScalar(w / 2);
    pos.push(p.x + s.x, p.y + s.y, p.z + s.z, p.x - s.x, p.y - s.y, p.z - s.z);
    if (i) { const a = (i - 1) * 2; idx.push(a, a + 1, a + 3, a, a + 3, a + 2); }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  // 帯の向きは点列の進む向きで決まるので、法線を表面側にそろえる
  const nrm = g.getAttribute('normal') as THREE.BufferAttribute;
  for (let i = 0; i < nrm.count; i++) {
    const want = P[i >> 1].n;
    if (nrm.getX(i) * want.x + nrm.getY(i) * want.y + nrm.getZ(i) * want.z < 0) {
      const ix = g.index!.array as Uint16Array | Uint32Array;
      for (let k = 0; k < ix.length; k += 3) { const tmp = ix[k + 1]; ix[k + 1] = ix[k + 2]; ix[k + 2] = tmp; }
      g.computeVertexNormals();
      break;
    }
  }
  return g;
}

/**
 * カウル (ボンネットの後端) とデッキ (トランクの前端) の継ぎ目をふさぐ帯。
 * 下半身の上面 (P6 → 中央 → P6') とキャビンの断面 (G0 → ルーフ → G0') は 同じ平面 z にあり、両端でつながっているが、
 * 間は 数センチ開く (キャビンのほうが高いことが多い)。そこから 車内の暗い面が見えたり 向こう側が透けたりしないよう、
 * 2 本の曲線を 弧長の割合で 対応づけて 帯で埋める。表と裏の両面 (頂点も別) を作る。
 */
function seamCap(z: number, n = 48) {
  const lo = lowerRing(z).pts.slice(LOWER_COUNTS.slice(0, 6).reduce((a, b) => a + b, 0), LOWER_COUNTS.reduce((a, b) => a + b, 0) * 2 - LOWER_COUNTS.slice(0, 6).reduce((a, b) => a + b, 0) + 1);
  const hi = cabinRing(z).pts;
  const at = (poly: V2[], u: number): V2 => {
    const len: number[] = [0];
    for (let i = 1; i < poly.length; i++) len.push(len[i - 1] + Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]));
    const d = u * len[len.length - 1];
    let i = 1; while (i < poly.length - 1 && len[i] < d) i++;
    const t = Math.min(1, Math.max(0, (d - len[i - 1]) / Math.max(1e-9, len[i] - len[i - 1])));
    return [poly[i - 1][0] + (poly[i][0] - poly[i - 1][0]) * t, poly[i - 1][1] + (poly[i][1] - poly[i - 1][1]) * t];
  };
  const pos: number[] = [], idx: number[] = [];
  for (let k = 0; k <= n; k++) { const a = at(lo, k / n), b = at(hi, k / n); pos.push(a[0], a[1], z, b[0], b[1], z); }
  for (let k = 0; k < n; k++) { const a = k * 2; idx.push(a, a + 1, a + 3, a, a + 3, a + 2); }
  const m = pos.length / 3, all = [...pos, ...pos], ix = [...idx, ...idx.map((i) => i + m).reverse()];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(all, 3));
  g.setIndex(ix);
  g.computeVertexNormals();
  return g;
}

  return { lowerCtrl, lowerRing, cabinCtrl, cabinRing, LOWER_COUNTS, CABIN_COUNTS, sideX, topY, sidePoint, topPoint, surfaceGrid, sideDecal, topDecal, surfaceLine, seamCap };
}

/** 左右反転 (巻き方向も直す) */
export function mirrorX(g: THREE.BufferGeometry) {
  const m = (g.index ? g.toNonIndexed() : g.clone());
  m.scale(-1, 1, 1);
  const p = m.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i += 3) {
    for (const attr of Object.values(m.attributes) as THREE.BufferAttribute[]) {
      for (let c = 0; c < attr.itemSize; c++) {
        const a = attr.getComponent(i + 1, c); attr.setComponent(i + 1, c, attr.getComponent(i + 2, c)); attr.setComponent(i + 2, c, a);
      }
    }
  }
  m.computeVertexNormals();
  return m;
}

export function pointInPoly(x: number, y: number, poly: V2[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** 閉じた多角形の角を丸め (2次ベジェ)、約 1cm 間隔に細分する */
export function roundPoly(pts: V2[], r: number, step = 0.01): V2[] {
  const n = pts.length, raw: V2[] = [];
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n], p = pts[i], p1 = pts[(i + 1) % n];
    const d0 = Math.hypot(p0[0] - p[0], p0[1] - p[1]), d1 = Math.hypot(p1[0] - p[0], p1[1] - p[1]);
    const rr = Math.min(r, d0 * 0.45, d1 * 0.45);
    const a: V2 = [p[0] + ((p0[0] - p[0]) * rr) / d0, p[1] + ((p0[1] - p[1]) * rr) / d0];
    const b: V2 = [p[0] + ((p1[0] - p[0]) * rr) / d1, p[1] + ((p1[1] - p[1]) * rr) / d1];
    for (let k = 0; k <= 6; k++) {
      const t = k / 6, u = 1 - t;
      raw.push([u * u * a[0] + 2 * u * t * p[0] + t * t * b[0], u * u * a[1] + 2 * u * t * p[1] + t * t * b[1]]);
    }
  }
  const out: V2[] = [];
  for (let i = 0; i < raw.length; i++) {
    const a = raw[i], b = raw[(i + 1) % raw.length], k = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) continue;
    for (let j = 0; j < k; j++) out.push([a[0] + ((b[0] - a[0]) * j) / k, a[1] + ((b[1] - a[1]) * j) / k]);
  }
  return out;
}
/** 多角形の辺上で最も近い点と距離 */
export function nearestOnPoly(x: number, y: number, poly: V2[]): [number, number, number] {
  let best: [number, number, number] = [x, y, Infinity];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
    const t = L > 0 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / L)) : 0;
    const px = a[0] + dx * t, py = a[1] + dy * t, d = Math.hypot(x - px, y - py);
    if (d < best[2]) best = [px, py, d];
  }
  return best;
}
/** 面の向き (頂点0の法線) を want 側にそろえる */
export function orient(g: THREE.BufferGeometry, want: THREE.Vector3) {
  g.computeVertexNormals();
  const nr = g.getAttribute('normal') as THREE.BufferAttribute;
  if (nr.getX(0) * want.x + nr.getY(0) * want.y + nr.getZ(0) * want.z < 0) {
    const ix = g.index!.array as Uint16Array | Uint32Array;
    for (let k = 0; k < ix.length; k += 3) { const t = ix[k + 1]; ix[k + 1] = ix[k + 2]; ix[k + 2] = t; }
    g.computeVertexNormals();
  }
  return g;
}
/** 多角形 (x,z) の内側を重心からの同心リングで張った面。at(x, z, t) → 3D 点 (t=0 中心 .. 1 縁) */
export function polyPatch(poly: V2[], at: (x: number, z: number, t: number) => THREE.Vector3, want: THREE.Vector3, rings = 5) {
  const n = poly.length;
  const cx = poly.reduce((a, p) => a + p[0], 0) / n, cz = poly.reduce((a, p) => a + p[1], 0) / n;
  const pos: number[] = [], idx: number[] = [];
  const c = at(cx, cz, 0); pos.push(c.x, c.y, c.z);
  for (let k = 1; k <= rings; k++) {
    const t = k / rings;
    for (const [x, z] of poly) { const p = at(cx + (x - cx) * t, cz + (z - cz) * t, t); pos.push(p.x, p.y, p.z); }
  }
  for (let i = 0; i < n; i++) idx.push(0, 1 + i, 1 + ((i + 1) % n));
  for (let k = 1; k < rings; k++) {
    const r0 = 1 + (k - 1) * n, r1 = 1 + k * n;
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; idx.push(r0 + i, r1 + i, r1 + j, r0 + i, r1 + j, r0 + j); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return orient(g, want);
}
/** 閉じた輪郭に沿った帯 (a 側の点列 → b 側の点列)。凹みの側壁など */
export function polyWall(poly: V2[], a: (x: number, z: number) => THREE.Vector3, b: (x: number, z: number) => THREE.Vector3) {
  const pos: number[] = [], idx: number[] = [], n = poly.length;
  for (const [x, z] of poly) { const p = a(x, z), q = b(x, z); pos.push(p.x, p.y, p.z, q.x, q.y, q.z); }
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; idx.push(i * 2, i * 2 + 1, j * 2 + 1, i * 2, j * 2 + 1, j * 2); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** (z, y) の断面を x0..x1 に押し出す */
export function extrudeZY(pts: V2[], x0: number, x1: number, bevel = 0) {
  const s = new THREE.Shape();
  pts.forEach(([z, y], i) => (i ? s.lineTo(-z, y) : s.moveTo(-z, y)));
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: x1 - x0 - bevel * 2, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 8 });
  g.applyMatrix4(new THREE.Matrix4().set(0, 0, 1, x0 + bevel, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 0, 1));
  return g;
}
export const rbox = (w: number, h: number, d: number, r = 0.01, seg = 2) =>
  new RoundedBoxGeometry(w, h, d, seg, Math.min(r, w / 2 - 1e-4, h / 2 - 1e-4, d / 2 - 1e-4));
export function roundRect(w: number, h: number, r: number) {
  const s = new THREE.Shape(), x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
  return new THREE.ShapeGeometry(s, 6);
}
export function mat4(p: [number, number, number], r: [number, number, number] = [0, 0, 0], s?: [number, number, number]) {
  return new THREE.Matrix4().compose(v3(...p), new THREE.Quaternion().setFromEuler(new THREE.Euler(...r, 'YXZ')), s ? v3(...s) : v3(1, 1, 1));
}

/** 材質ごとに結合 */
export class Batcher {
  private buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
  add(geo: THREE.BufferGeometry, material: THREE.Material, m?: THREE.Matrix4, both = false) {
    const list = this.buckets.get(material) ?? [];
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    if (m) g.applyMatrix4(m);
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal'].includes(k)) g.deleteAttribute(k);
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    g.clearGroups();
    list.push(g);
    if (both) list.push(mirrorX(g));     // 配置後に左右反転
    this.buckets.set(material, list);
  }
  build(parent: THREE.Object3D, shadows = true) {
    for (const [m, list] of this.buckets) {
      const merged = mergeGeometries(list, false);
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, m);
      mesh.castShadow = shadows && !m.transparent;
      mesh.receiveShadow = true;
      parent.add(mesh);
    }
    this.buckets.clear();
  }
}
